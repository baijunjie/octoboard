import React, { useState } from "react";

import { Dialog } from "../components/dialog/Dialog";
import { useSubmitValidation } from "../components/dialog/dialogHooks";
import { HOST_ADDRESS_LIMIT, textLength } from "../components/form/textLength";
import { TextInput } from "../components/form/TextInput";
import { isolate } from "../i18n/isolate";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";

/** What a host name or an address is made of besides letters and digits: `.`, `-`, `_` for a name, `:` for an IPv6
 * address, `%` for its zone. Nothing a shell reads as its own (spaces, quotes, `;`, `$`, `&`, `|`, backslash and the
 * like), since the forward command is run as typed. */
const ADDRESS_SYMBOLS = [".", "-", "_", ":", "%"];
const ADDRESS_CHARACTERS = new RegExp(`^[\\p{L}\\p{N}${ADDRESS_SYMBOLS.map((symbol) => (symbol === "-" ? "\\-" : symbol)).join("")}]+$`, "u");

/** `value` as an address, with the brackets an IPv6 address is written in taken off once, the daemon and the command
 * putting them where they belong (the field has trimmed it). */
function addressOf(value: string): string {
  return value.replace(/^\[(.*)\]$/, "$1");
}

/**
 * The dialog behind an `AddressToken`'s last item, "Enter the address yourself": one field for the address, a host name
 * or an IP address, not blank, no longer than the daemon takes and with no character a command would read as its own,
 * refused under the field from the first Save on. Nothing changes until Save: `onSubmit` gets the address without the
 * brackets of an IPv6 one, and Cancel leaves what the text shows as it was.
 */
export function AddressDialog({ initialAddress, onSubmit, onClose }: { initialAddress: string; onSubmit: (address: string) => void; onClose: () => void }): React.ReactElement {
  const t = useT();
  const [value, setValue] = useState(initialAddress);
  const { shown, attempt } = useSubmitValidation();
  const address = addressOf(value);
  const message = address === "" || textLength(address) > HOST_ADDRESS_LIMIT
    ? t("settings.remoteAccess.address.invalid", { limit: HOST_ADDRESS_LIMIT })
    : !ADDRESS_CHARACTERS.test(address)
      ? <Message id="settings.remoteAccess.address.characters" params={{ characters: <InlineReference monospace unbroken>{ADDRESS_SYMBOLS.join(" ")}</InlineReference> }} />
      : undefined;

  const submit = () => {
    if (!attempt(message)) return;
    onSubmit(address);
    onClose();
  };

  return (
    <Dialog title={t("settings.remoteAccess.address.dialogTitle")} onClose={onClose} submitLabel={t("common.save")} onSubmit={submit} size="sm">
      <TextInput
        label={t("settings.remoteAccess.address.field")}
        hideLabel
        value={value}
        onChange={setValue}
        placeholder={t("common.example", { example: isolate("my-mac.local") })}
        errorMessage={shown(message)}
        ltrValue
        autoFocus
      />
    </Dialog>
  );
}
