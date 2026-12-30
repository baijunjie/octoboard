import React, { useEffect, useState } from "react";

import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { CopyCommand } from "../components/controls/CopyBox";
import { QrCode } from "../components/qr/QrCode";
import { useDocsUrl } from "../components/hooks/useDocsUrl";
import { ExternalLink } from "../components/text/ExternalLink";
import { DOCS_LINKS } from "../format/docsLinks";
import { InlineReference } from "../i18n/InlineReference";
import { isolate } from "../i18n/isolate";
import { Message, useT } from "../i18n/react";
import type { RemoteConnectionTarget } from "../platform";
import type { ConnectionDetails, RemoteAccess } from "../protocol";
import { UNAVAILABLE_FADE } from "../primitives";
import { connectionAuthority, parseConnectionDetails } from "../remoteDaemons/connectionDetails";
import { DEFAULT_SSH_PORT } from "../remoteDaemons/sshDestination";
import { offersConnectionHosts } from "./accessState";
import { AddressChoiceDialog, AddressToken, PortToken, useAddressChoice } from "./AddressToken";
import { connectionHosts } from "./connectionTarget";
import { PortDialog } from "./PortDialog";
import { SettingRow } from "./SettingRow";
import { useConnectionDetails } from "./useConnectionDetails";

/**
 * The Access section's Connection details row: the line another device's application fills its Add remote device form
 * from, with a copy action, its QR code and the link to the guide on connecting from another network. Where the daemon can
 * give the details at a host of the client's choosing (`offersConnectionHosts`), the host in the line is a token that opens
 * a menu (`AddressToken`, as the forward command's address is) of the hosts to carry: in a remote window the address this
 * window's SSH connection goes to first (so a phone scanning the QR code reaches the computer the way this window does),
 * then the addresses the daemon lists, the first chosen to begin with, and a last item that asks for a host to be typed
 * (`AddressDialog`). The details shown are the snapshot's while it already names the chosen host (and SSH port, a remote
 * window's own, or the snapshot's locally, until the user chooses another port), otherwise the daemon's answer to `connection_details` (see
 * `useConnectionDetails`). The token and the check mark always stand on the host chosen; while its answer is awaited the
 * line is dimmed and Copy is unavailable, so that what is copied is always the details of the host the token shows. A
 * request that fails puts the choice back on the host and port of the details shown and says so in an Alert under the line, until
 * the next choice. `target` is the host and port this window's SSH connection goes to (`useConnectionTarget`):
 * `undefined` while the shell has not said, `null` where there is none.
 */
export function ConnectionDetailsRow({ remoteAccess, connection, target }: { remoteAccess: RemoteAccess; connection: ConnectionDetails; target: RemoteConnectionTarget | null | undefined }): React.ReactElement {
  const t = useT();
  const fromAnotherNetworkUrl = useDocsUrl(DOCS_LINKS.fromAnotherNetwork);
  // Offered once the shell has said which host this window connects to, so that the choices do not change under the user.
  const offered = offersConnectionHosts(remoteAccess) && target !== undefined;
  const hosts = offered ? connectionHosts(target, remoteAccess.server_addresses ?? []) : [];
  const [alerted, setAlerted] = useState<string | null>(null);
  const [editingPort, setEditingPort] = useState(false);
  const [customPort, setCustomPort] = useState<number>();
  const initial = parseConnectionDetails(connection.text);
  // The SSH port of the details a failed request was put back on, until the choice changes: the window's own port then
  // no longer applies to the host the choice is back on.
  const [revertedPort, setRevertedPort] = useState<number | null>(null);
  const choice = useAddressChoice(hosts, () => {
    setAlerted(null);
    setRevertedPort(null);
  });
  const port = revertedPort ?? customPort ?? target?.port ?? initial?.port ?? DEFAULT_SSH_PORT;
  const host = choice.address ?? initial?.host;
  const { details: shown, shownHost, shownPort, pending, failed } = useConnectionDetails(connection, offered ? host : undefined, port === DEFAULT_SSH_PORT ? undefined : port);
  const authority = offered ? connectionAuthority(shown.text) : undefined;
  // A request that failed puts the choice back on the host and port of the details shown, and the Alert says so until the
  // choice changes again.
  useEffect(() => {
    if (!failed || host === undefined) return;
    setAlerted(host);
    if (shownHost === undefined) return;
    setRevertedPort(shownPort ?? null);
    if (customPort !== undefined && customPort !== shownPort) setCustomPort(shownPort);
    choice.set(shownHost);
  }, [failed]);
  const hostShown = choice.address === undefined ? undefined : choice.address.includes(":") ? `[${choice.address}]` : choice.address;

  return (
    <>
      <SettingRow
        searchId="remote-access.connection"
        label={t("settings.remoteAccess.connection.label")}
        description={
          <Message
            id={authority ? "settings.remoteAccess.connection.descriptionPick" : "settings.remoteAccess.connection.description"}
            params={{ addRemoteDaemon: <InlineReference>{t("remoteDaemons.add")}</InlineReference>, ssh: <InlineReference>{t("remoteDaemons.direct.ssh")}</InlineReference>, fillIn: <InlineReference>{t("remoteDaemons.form.details.fill")}</InlineReference> }}
          />
        }
        below={
          <div className="flex flex-col gap-3">
            <div aria-busy={pending || undefined} className="flex flex-col gap-3">
              <CopyCommand
                text={shown.text}
                unavailable={pending}
                content={authority && (
                  <>
                    <span className={pending ? UNAVAILABLE_FADE : undefined}>{shown.text.slice(0, authority.hostStart)}</span>
                    <AddressToken shown={hostShown ?? shown.text.slice(authority.hostStart, authority.hostEnd)} label={t("settings.remoteAccess.connection.hostChange", { address: isolate(hostShown ?? shown.text.slice(authority.hostStart, authority.hostEnd)) })} choice={choice} />
                    {host && shownPort !== undefined && authority.authorityEnd > authority.hostEnd
                      ? <>
                        :<PortToken port={port} onPress={() => setEditingPort(true)} />
                        <span className={pending ? UNAVAILABLE_FADE : undefined}>{shown.text.slice(authority.authorityEnd)}</span>
                      </>
                      : <span className={pending ? UNAVAILABLE_FADE : undefined}>{shown.text.slice(authority.hostEnd)}</span>}
                  </>
                )}
                copyText={t("settings.remoteAccess.connection.copy")}
                failedText={t("settings.remoteAccess.connection.copyFailed")}
              />
              <div className={pending ? UNAVAILABLE_FADE : undefined}>
                <QrCode rows={shown.qr} label={t("settings.remoteAccess.connection.qr")} />
              </div>
            </div>
            {alerted !== null && <ErrorAlert announce title={<Message id="settings.remoteAccess.connection.failedTitle" params={{ host: <InlineReference monospace wrap>{alerted}</InlineReference> }} />} />}
            <p className="text-sm">
              <ExternalLink href={fromAnotherNetworkUrl}>{t("docs.fromAnotherNetwork")}</ExternalLink>
            </p>
          </div>
        }
      />
      {editingPort && <PortDialog initialPort={port} title={t("remoteDaemons.form.port")}
        description={t("settings.remoteAccess.connection.portHelp")} failure={t("settings.remoteAccess.connection.failedTitle", { host: host ?? "" })}
        save={(next) => {
          setAlerted(null);
          setRevertedPort(null);
          setCustomPort(next);
        }} onClose={() => setEditingPort(false)} />}
      <AddressChoiceDialog choice={choice} initialAddress={choice.address ?? shownHost ?? ""} />
    </>
  );
}
