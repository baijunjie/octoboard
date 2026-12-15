import React from "react";

import { OptionSelect } from "../components/form/OptionSelect";
import { Message, useT } from "../i18n/react";
import type { UpdateChannel } from "../platform";
import type { Received } from "../protocol";
import { isUpdateChannel } from "../updates/updateChannel";
import { SettingRow, SwitchSettingRow } from "./SettingRow";

/** The switch for the automatic checks and the channel followed, the two rows every form of the section has. In the
 * window of a daemon elsewhere (`remote`) the checks are the daemon's own, so the switch's description names the daemon
 * instead of the app. A channel this build does not know is shown as an empty choice, and choosing one of the two
 * replaces it. */
export function UpdatePreferenceRows({ autoCheck, channel, remote, onAutoCheck, onChannel }: { autoCheck: boolean; channel: Received<UpdateChannel>; remote?: boolean; onAutoCheck: (value: boolean) => void; onChannel: (channel: UpdateChannel) => void }): React.ReactElement {
  const t = useT();
  const channels: { value: Received<UpdateChannel>; label: string }[] = [
    { value: "stable", label: t("settings.updates.channel.stable") },
    { value: "beta", label: t("settings.updates.channel.beta") },
  ];
  return (
    <>
      <SwitchSettingRow
        searchId="updates.autoCheck"
        label={t("settings.updates.autoCheck.label")}
        description={
          remote
            ? autoCheck ? <Message id="settings.updates.autoCheck.description.remote.on" /> : <Message id="settings.updates.autoCheck.description.remote.off" />
            : autoCheck ? <Message id="settings.updates.autoCheck.description.on" /> : <Message id="settings.updates.autoCheck.description.off" />
        }
        isSelected={autoCheck}
        onChange={onAutoCheck}
      />
      <SettingRow fill searchId="updates.channel" label={t("settings.updates.channel.label")} description={t("settings.updates.channel.description")}>
        <OptionSelect<Received<UpdateChannel>>
          inline
          label={t("settings.updates.channel.label")}
          options={channels}
          value={channel}
          onChange={(value) => { if (isUpdateChannel(value)) onChannel(value); }}
        />
      </SettingRow>
    </>
  );
}

