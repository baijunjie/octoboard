import React from "react";

import { Message, useCurrentLanguage, useT } from "../i18n/react";
import type { DirectDevice } from "../protocol";

export function deviceSourceLabel(device: DirectDevice) {
  return device.source.channel === "local" ? "settings.direct.local"
    : device.source.channel === "shared_owner" ? "settings.direct.shared" : "settings.direct.unknown";
}

export function DeviceDetails({ device }: { device: DirectDevice }): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const source = deviceSourceLabel(device);
  return (
    <div className="text-sm text-app-muted">
      <div>{t("settings.direct.paired", { time: date.format(device.paired_at) })}</div>
      <div>{t("settings.direct.used", { time: device.last_used_at === null ? t("settings.direct.never") : date.format(device.last_used_at) })}</div>
      <div><Message id="settings.direct.source" params={{ source: t(source) }} /></div>
    </div>
  );
}
