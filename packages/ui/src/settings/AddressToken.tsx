import React, { useState } from "react";
import { Network, Pencil } from "lucide-react";

import { FadeOverflow } from "../components/text/FadeOverflow";
import { MenuItems } from "../components/menus/MenuItems";
import type { ActionMenuEntry } from "../components/menus/menuEntries";
import { useT } from "../i18n/react";
import { BareButton, Menu, MenuPopover, MenuTrigger } from "../primitives";
import { AddressDialog } from "./AddressDialog";

/** How the address in a command or in details looks: a token in the monospace text that reads as pressable (dotted
 * underline, a fill on hover and while its menu is open, the application's focus ring on keyboard focus, drawn inside
 * the token, with HeroUI's 2px ring offset taken off (it would put the band 2px further in), so that it does not cover
 * the `:` or `@` beside it), kept to the text's own size. Its horizontal padding (2px, the ring's width, so that the ring
 * clears the token's own glyphs) is taken back by a negative margin, so that what follows it (`:22`) is not pushed away;
 * the ring marks the focused token, so its dotted underline is off then (it would draw over the ring's bottom band), and
 * the ring may touch the edge of the neighbouring `@` or `:`. It has no vertical padding, which would make the first line
 * taller. Its pointer target is stretched to 24px tall by an `::after`, which draws nothing. */
const TOKEN_CLASS =
  "relative -mx-0.5 inline cursor-pointer rounded-sm px-0.5 bg-default/60 font-[inherit] text-[length:inherit] underline decoration-dotted underline-offset-4 outline-none hover:bg-default aria-expanded:bg-default ui-keyboard-focus:ring-2 ui-keyboard-focus:ring-inset ui-keyboard-focus:ring-offset-0 ui-keyboard-focus:ring-focus ui-keyboard-focus:no-underline after:absolute after:inset-x-0 after:-inset-y-0.5 after:content-['']";

export function PortToken({ port, onPress }: { port: number; onPress: () => void }): React.ReactElement {
  const t = useT();
  return (
    <BareButton className={TOKEN_CLASS} label={t("settings.remoteAccess.connection.portName", { port: String(port) })} onPress={onPress}>
      {port}
    </BareButton>
  );
}

/** The choice of an address among a list, with a typed one beside it: what `AddressToken` and its dialog read and set. */
export interface AddressChoice {
  addresses: readonly string[];
  /** The address chosen: the typed one, else the one picked while it is still listed, else the first; undefined with
   * none listed and none typed. */
  address: string | undefined;
  typed: string | null;
  entering: boolean;
  pick: (address: string) => void;
  type: (address: string) => void;
  startEntering: () => void;
  stopEntering: () => void;
  /** Puts the choice on `address`, as a pick where it is listed and as a typed one where it is not. */
  set: (address: string) => void;
}

/** The state of an address choice over `addresses`: nothing picked to begin with, so the first one stands. `onChange` is
 * called when the user picks or types an address. */
export function useAddressChoice(addresses: readonly string[], onChange?: () => void): AddressChoice {
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [entering, setEntering] = useState(false);
  const set = (address: string) => {
    const listed = addresses.find((value) => value.toLowerCase() === address.toLowerCase());
    if (listed !== undefined) {
      setTyped(null);
      setPicked(listed);
    } else {
      setTyped(address);
    }
  };
  return {
    addresses,
    address: typed ?? (picked !== null && addresses.includes(picked) ? picked : addresses[0]),
    typed,
    entering,
    pick: (address) => {
      onChange?.();
      setTyped(null);
      setPicked(address);
    },
    type: (address) => {
      onChange?.();
      setTyped(address);
    },
    startEntering: () => setEntering(true),
    stopEntering: () => setEntering(false),
    set,
  };
}

/**
 * An address inside a piece of text (the forward command's `<server>`, the host of the connection details) as a token
 * that opens a menu of the `choice`'s addresses, the one chosen checked, and a last item, "Enter the address yourself",
 * that opens `AddressChoiceDialog` (checked while a typed address stands). The token shows `shown` and is named `label`
 * for assistive technology; it is a menu trigger, so the keyboard reaches and opens it.
 */
export function AddressToken({ shown, label, choice }: { shown: string; label: string; choice: AddressChoice }): React.ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const selected = choice.typed === null ? (choice.address ?? null) : null;
  const entries: ActionMenuEntry[] = [
    ...choice.addresses.map((value) => ({ label: value, content: <FadeOverflow as="span" className="block font-mono text-xs" dir="ltr" titleWhenClipped={value}>{value}</FadeOverflow>, icon: Network, selected: value === selected, onClick: () => choice.pick(value) })),
    { label: t("settings.remoteAccess.forward.address.manual"), icon: Pencil, selected: choice.typed !== null, onClick: choice.startEntering },
  ];
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger label={label} className={TOKEN_CLASS}>
        {shown}
      </MenuTrigger>
      <MenuPopover className="min-w-48 max-w-72">
        <MenuItems entries={entries} />
      </MenuPopover>
    </Menu>
  );
}

/** The dialog of an `AddressToken`'s last item, while the `choice` is being entered; it starts from `initialAddress` and
 * saves what is typed as the choice's. */
export function AddressChoiceDialog({ choice, initialAddress }: { choice: AddressChoice; initialAddress: string }): React.ReactElement | null {
  return choice.entering ? <AddressDialog initialAddress={initialAddress} onSubmit={choice.type} onClose={choice.stopEntering} /> : null;
}
