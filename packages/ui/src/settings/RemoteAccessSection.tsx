import React, { useState } from "react";

import { TextTabStrip } from "../components/tabs/TextTabStrip";
import { Tabs } from "../primitives";
import { SettingsTabPanel } from "./SettingsTabPanel";
import { useSettingsSearchFilter } from "./settingsSearchFilter";

import { AttendedStatusAnnouncer } from "../components/announce/AttendedStatusAnnouncer";
import { useHasPainted } from "../components/motion/useHasPainted";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import { daemonOs } from "../i18n/platformTerms";
import { windowKind } from "../platform";
import { useDaemonStore } from "../store";
import { anyServing, hasBrowserPort, remoteIsAlwaysOn, servedBrowserAddress, servedConnection } from "./accessState";
import { BrowserAndSshPanel } from "./BrowserAndSshPanel";
import { usePlatform } from "../platform/react";
import { useDirectHost } from "./directHost";
import { DirectAccessGroup } from "./DirectAccessGroup";
import { SettingsLead } from "./SettingsLead";
import { sshServerWords } from "./sshServerWords";
import { useRemoteLogin } from "./useRemoteLogin";
import { useSectionRefocus } from "./useSectionRefocus";

import type { SettingsNavigation } from "./sections";

export function AccessContent({ navigation }: { navigation?: SettingsNavigation }): React.ReactElement {
  return <RemoteAccessSection key={navigation?.nonce} initialTab={navigation?.section === "remote-access" ? navigation.accessTab : undefined} />;
}

/** Access in a browser is limited to direct pairing. Remote windows may also inspect SSH settings. */
export function RemoteAccessSection({ initialTab = "direct" }: { initialTab?: "direct" | "ssh" } = {}): React.ReactElement {
  const [tab, setTab] = useState(initialTab);
  const { shows, showsGroup } = useSettingsSearchFilter();
  const t = useT();
  const remoteAccess = useDaemonStore((s) => s.remoteAccess);
  // In the local window the daemon whose section it is runs on this computer; a remote window shows no SSH server row.
  const readOnly = windowKind() === "remote";
  const sshServer = sshServerWords(daemonOs());
  const loginOn = useRemoteLogin();
  // A failure that appears once the section has painted is announced; one already there as it opens is not.
  const hasPainted = useHasPainted();
  // What unmounts under focus: Rotate key when serving ends, Open System Settings when Remote Login turns on, the
  // browser group's local address controls when the port stops serving, and the connection details' with remote access.
  useSectionRefocus([anyServing(remoteAccess), loginOn, servedBrowserAddress(remoteAccess) !== null, servedConnection(remoteAccess) !== null]);

  const browser = usePlatform().kind === "browser" && !readOnly;
  const direct = useDaemonStore((s) => s.host?.direct_access === true);
  const host = useDirectHost();
  const browserPort = hasBrowserPort(remoteAccess);

  const directLead = direct ? (
    <SettingsLead>{host.local ? t("settings.direct.lead") : host.name
      ? <Message id={browser ? "settings.direct.browser" : "settings.direct.remote"} params={{ host: <InlineReference>{host.name}</InlineReference> }} />
      : t("settings.direct.unnamed")}</SettingsLead>
  ) : null;
  const directRows = direct && <DirectAccessGroup host={host} />;
  if (browser || !remoteAccess) return <>{directLead}{directRows}</>;
  const directShown = shows("remote-access.direct");
  const sshShown = showsGroup("settings.remoteAccess.group.browsers") || showsGroup("settings.remoteAccess.group.login") || showsGroup("settings.remoteAccess.group.app") || showsGroup("settings.remoteAccess.group.key") || showsGroup("settings.remoteAccess.group.sshKey");
  const selected = !directShown ? "ssh" : !sshShown ? "direct" : tab;
  const accessRows = <BrowserAndSshPanel remoteAccess={remoteAccess} loginOn={loginOn} announce={hasPainted} readOnly={readOnly} />;
  return (
    <>
      {directLead ?? <SettingsLead>
        {readOnly
          ? remoteIsAlwaysOn(remoteAccess)
            ? <Message id="settings.remoteAccess.leadRemoteServer" params={{ on: <InlineReference monospace>octoboardd browser on</InlineReference>, off: <InlineReference monospace>octoboardd browser off</InlineReference> }} />
            : <Message id="settings.remoteAccess.leadRemoteApp" />
          : <Message id={browserPort ? "settings.remoteAccess.lead" : "settings.remoteAccess.leadApp"} />}
      </SettingsLead>}
      {direct ? (
        <Tabs variant="underline" selectedKey={selected} disabledKeys={!directShown ? ["direct"] : !sshShown ? ["ssh"] : []}
          onSelectionChange={(key) => setTab(key === "ssh" ? "ssh" : "direct")} className="gap-0">
          <TextTabStrip label={t("settings.section.access")} underline="hairline" tabs={[
            { id: "direct", label: t("settings.direct.label") },
            { id: "ssh", label: t("settings.direct.ssh") },
          ]} />
          <SettingsTabPanel id="direct">{directRows}</SettingsTabPanel>
          <SettingsTabPanel id="ssh">{accessRows}</SettingsTabPanel>
        </Tabs>
      ) : accessRows}
      {/* Announce changes made in System Settings when the user returns to the window. */}
      <AttendedStatusAnnouncer text={loginOn === undefined ? undefined : t(loginOn ? sshServer.announcedOn : sshServer.announcedOff)} />
    </>
  );
}
