import React from "react";

import { HelpTip } from "../components/hint/HelpTip";
import { useT } from "../i18n/react";
import { offersSetting, useDaemonStore } from "../store";
import { booleanSetting, type BooleanField } from "../configuration/booleanSettings";
import { SwitchSettingRow } from "./SettingRow";
import { useSectionRefocus } from "./useSectionRefocus";
import { useSettingsWrite } from "./useSettingsWrite";

/** A setting that is one on/off switch the daemon holds (`booleanSetting` gives each its copy; see
 * `Settings.<field>` in protocol.generated.ts for what it does). The write is based on the setting's version in the
 * store, so another client's change to it is refused as a conflict, and the switch, which shows the store's value,
 * shows that change (see `useSettingsWrite`). A daemon that does not send the setting (one of the same generation
 * released before it) is offered no row, since it would drop the write; the row leaves when its settings arrive
 * without it, so focus on its switch then goes back as `useSectionRefocus` says. `motionKey` names the row for a list
 * that animates the rows around it (`useListMotion`). `detail` follows the description, for what it says that depends
 * on more than the setting's value; it is not searched, so it never starts the description. */
export function DaemonSwitchSetting({ field, motionKey, detail }: { field: BooleanField; motionKey?: string; detail?: React.ReactNode }): React.ReactElement | null {
  const t = useT();
  const write = useSettingsWrite();
  const enabled = useDaemonStore((s) => s.settings[field]);
  const offered = useDaemonStore((s) => offersSetting(s, field));
  useSectionRefocus([offered]);
  const { label, description, help } = booleanSetting(field);

  const setEnabled = (value: boolean) => write({ [field]: value }, [field]);
  if (!offered) return null;

  return (
    <SwitchSettingRow
      searchId={field}
      motionKey={motionKey}
      label={t(label)}
      help={help && <HelpTip label={t(help.label)}>{t(help.text)}</HelpTip>}
      description={
        <>
          {t(enabled ? description.on : description.off)}
          {detail}
        </>
      }
      isSelected={enabled}
      onChange={setEnabled}
    />
  );
}
