import React from "react";

import { CopyCommand } from "../components/controls/CopyBox";
import { useT } from "../i18n/react";
import { isolate } from "../i18n/isolate";
import { AddressChoiceDialog, AddressToken, useAddressChoice } from "./AddressToken";

/** The forward command's placeholder for the remote host, which stands until an address is chosen or entered. */
const SERVER_PLACEHOLDER = "<server>";

/** The SSH forward command to copy, with the address the computer running it reaches the daemon's by as a token in it
 * (`AddressToken`): its menu lists `addresses` (this computer's name and addresses as the daemon lists them, the first
 * chosen to begin with, so the command is ready to copy) and a last item, "Enter the address yourself", which asks for
 * one in `AddressDialog`. The command's text, which the copy button copies, carries what the token shows, an address
 * typed once it is saved and never before. With no `addresses` the token shows the command's `<server>` and its menu
 * holds the last item alone. A pick that the daemon stops listing falls back to the first address; a typed one stays. A
 * command with no placeholder is shown as the daemon gave it, plain. */
export function ForwardCommand({ command: daemonCommand, addresses, port, copyText, failedText }: {
  command: string;
  addresses: readonly string[];
  /** The SSH port the command is to reach where it is not the default one (a remote window's connection's): put in the
   * command as `ssh -p`, so that what Copy copies works from this computer. */
  port?: number;

  copyText: string;
  failedText: string;
}): React.ReactElement {
  const t = useT();
  const command = port === undefined ? daemonCommand : daemonCommand.replace(/^ssh /, `ssh -p ${port} `);
  const choice = useAddressChoice(addresses);
  const at = command.indexOf(SERVER_PLACEHOLDER);
  if (at < 0) {
    return <CopyCommand text={command} copyText={copyText} failedText={failedText} />;
  }
  const address = choice.address ?? SERVER_PLACEHOLDER;
  const before = command.slice(0, at);
  const after = command.slice(at + SERVER_PLACEHOLDER.length);
  return (
    <>
      <CopyCommand
        text={before + address + after}
        content={
          <>
            {before}
            <AddressToken shown={address} label={t("settings.remoteAccess.forward.address.change", { address: isolate(address) })} choice={choice} />
            {after}
          </>
        }
        copyText={copyText}
        failedText={failedText}
      />
      <AddressChoiceDialog choice={choice} initialAddress={choice.address ?? ""} />
    </>
  );
}
