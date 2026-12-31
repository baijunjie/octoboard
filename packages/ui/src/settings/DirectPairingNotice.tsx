import React from "react";

import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import { focusAfterModalCloses } from "../components/focus/modalFocus";
import { DeviceDetails } from "./DeviceDetails";
import { useDaemon, useDaemonStore } from "../store";
import { useDirectHost } from "./directHost";
import { validName } from "./directManager";
import type { OpenSettings } from "./settingsLauncher";

/** Every client receives the notice. The daemon advertises roster access separately. */
export function DirectPairingNotice({ openSettings }: { openSettings: OpenSettings }): React.ReactElement | null {
  const { store } = useDaemon();
  const device = useDaemonStore((s) => s.directNoticeHeld ? undefined : s.directNotices[0]);
  const direct = useDaemonStore((s) => s.host?.direct_access === true);
  const host = useDirectHost();
  const t = useT();
  if (!device) return null;
  const name = <InlineReference wrap dir="auto">{validName(device.name) ? device.name : t("settings.direct.unknownDevice")}</InlineReference>;
  const close = () => {
    store.setState((s) => ({ directNotices: s.directNotices.filter((item) => item !== device) }));
    focusAfterModalCloses();
  };
  return (
    <ConfirmDialog lending="local" key={device.device} unprompted title={t("settings.direct.notice")}
      subject={host.name
        ? <Message id="settings.direct.noticeBody" params={{ device: name, host: <InlineReference wrap dir="auto">{host.name}</InlineReference> }} />
        : <Message id={host.local ? "settings.direct.noticeBodyLocal" : "settings.direct.noticeBodyUnnamed"} params={{ device: name }} />}
      message={<DeviceDetails device={device} />} confirmLabel={t(direct ? "settings.direct.review" : "common.close")}
      hideCancel={!direct} cancelLabel={t("common.close")} errorTitle={t("settings.direct.failed")} onCancel={close}
      onConfirm={async () => {
        close();
        if (direct && store.getState().host?.direct_access === true) openSettings("remote-access", { accessTab: "direct" });
      }} />
  );
}
