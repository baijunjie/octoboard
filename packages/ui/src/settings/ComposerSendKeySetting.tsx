import React from "react";

import { COMPOSER_SEND_KEYS, composerSendKey } from "../composer/composerSetting";
import { sendKeyDescription, sendKeyName } from "../composer/sendKeyNames";
import { OptionSelect } from "../components/form/OptionSelect";
import { useT } from "../i18n/react";
import { useHost } from "../platform/react";
import { SettingRow } from "./SettingRow";

/** The key that sends a message from the message composer: Enter, or ⌘ Enter (Ctrl Enter off macOS). This client's own
 * choice (`composerSendKey`), not the daemon's. The row is shown while the composer is off too, since the choice is kept
 * for when it is on. */
export function ComposerSendKeySetting(): React.ReactElement {
  const t = useT();
  const host = useHost();
  const sendKey = composerSendKey.useValue();
  const options = COMPOSER_SEND_KEYS.map((value) => ({ value, label: sendKeyName(value, t, host) }));
  return (
    <SettingRow fill searchId="composer-send-key" label={t("settings.composerSendKey.label")} description={sendKeyDescription(sendKey, t, host)}>
      <OptionSelect inline label={t("settings.composerSendKey.label")} options={options} value={sendKey} onChange={(value) => { if (value !== null) composerSendKey.set(value); }} />
    </SettingRow>
  );
}
