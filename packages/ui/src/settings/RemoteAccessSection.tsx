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
import { accessControls } from "./remoteAccessOffered";
import { useDaemonStore } from "../store";
import { anyServing, hasBrowserPort, remoteIsAlwaysOn, servedBrowserAddress, servedConnection } from "./accessState";
import { BrowserAndSshPanel } from "./BrowserAndSshPanel";
import { usePlatform } from "../platform/react";
import { useDirectHost } from "./directHost";
import { ExternalMcpPanel } from "./ExternalMcpPanel";
import { DirectAccessGroup } from "./DirectAccessGroup";
import { SettingsLead } from "./SettingsLead";
import { sshServerWords } from "./sshServerWords";
import { useRemoteLogin } from "./useRemoteLogin";
import { useSectionRefocus } from "./useSectionRefocus";

import type { SettingsNavigation } from "./sections";

export function AccessContent({ navigation }: { navigation?: SettingsNavigation }): React.ReactElement {
  return <RemoteAccessSection key={navigation?.nonce} initialTab={navigation?.section === "remote-access" ? navigation.accessTab : undefined} />;
}

export function RemoteAccessSection({ initialTab = "direct" }: { initialTab?: "direct" | "ssh" } = {}): React.ReactElement {
  const [tab, setTab] = useState<"direct" | "ssh" | "mcp">(initialTab);
  const { shows, showsGroup } = useSettingsSearchFilter();
  const t = useT();
  const remoteAccess = useDaemonStore((s) => s.remoteAccess);
  const accessVia = useDaemonStore((s) => s.host?.access_via);
  const controls = accessControls({ platform: usePlatform(), remoteAccess, accessVia });
  const sshServer = sshServerWords(daemonOs());
  const loginOn = useRemoteLogin();
  // A failure that appears once the section has painted is announced; one already there as it opens is not.
  const hasPainted = useHasPainted();
  // What unmounts under focus: Rotate key when serving ends, Open System Settings when Remote Login turns on, the
  // browser group's local address controls when the port stops serving, and the connection details' with remote access.
  useSectionRefocus([anyServing(remoteAccess), loginOn, servedBrowserAddress(remoteAccess) !== null, servedConnection(remoteAccess) !== null]);

  const direct = useDaemonStore((s) => s.host?.direct_access === true);
  const mcp = useDaemonStore((s) => s.host?.external_mcp === true) && controls.local;
  const host = useDirectHost();
  const browserPort = hasBrowserPort(remoteAccess);

  const remoteLead = !host.local && controls.direct ? (
    <SettingsLead>{host.name
      ? <Message id="settings.remoteAccess.connected" params={{ host: <InlineReference wrap dir="auto">{host.name}</InlineReference> }} />
      : t("settings.remoteAccess.connectedUnnamed")}</SettingsLead>
  ) : direct && !host.local ? (
    <SettingsLead>{host.name
      ? <Message id="settings.direct.remote" params={{ host: <InlineReference wrap dir="auto">{host.name}</InlineReference> }} />
      : t("settings.direct.unnamed")}</SettingsLead>
  ) : null;
  const directRows = direct && <DirectAccessGroup target={host} readOnly={!controls.direct} protectDirect={!controls.directSwitch} />;
  const mcpRows = mcp && <ExternalMcpPanel />;
  const directLead = <SettingsLead>{t("settings.direct.lead")}</SettingsLead>;
  const mcpLead = <SettingsLead>{t("settings.externalMcp.lead")}</SettingsLead>;
  if (!controls.network || !remoteAccess) return <>{remoteLead ?? (direct ? directLead : mcp && mcpLead)}{directRows}{mcpRows}</>;
  const directShown = shows("remote-access.direct");
  const sshShown = showsGroup("settings.remoteAccess.group.browsers") || showsGroup("settings.remoteAccess.group.login") || showsGroup("settings.remoteAccess.group.app") || showsGroup("settings.remoteAccess.group.key") || showsGroup("settings.remoteAccess.group.sshKey");
  const tabs = [
    ...(direct ? [{ id: "direct", label: t("settings.direct.label"), shown: directShown }] : []),
    { id: "ssh", label: t("settings.direct.ssh"), shown: sshShown },
    ...(mcp ? [{ id: "mcp", label: t("settings.externalMcp.label"), shown: shows("remote-access.mcp") }] : []),
  ];
  const selected = tabs.find((item) => item.id === tab && item.shown)?.id ?? tabs.find((item) => item.shown)?.id ?? tabs[0].id;
  const accessRows = <BrowserAndSshPanel remoteAccess={remoteAccess} loginOn={loginOn} announce={hasPainted} controls={controls} />;
  const sshLead = <SettingsLead><Message id={browserPort ? "settings.remoteAccess.lead" : "settings.remoteAccess.leadApp"} /></SettingsLead>;
  const overview = controls.local
    ? <SettingsLead>{t("settings.remoteAccess.overview")}</SettingsLead>
    : remoteLead ?? <SettingsLead>{remoteIsAlwaysOn(remoteAccess)
      ? <Message id="settings.remoteAccess.leadRemoteServer" params={{ on: <InlineReference monospace>octoboardd browser on</InlineReference>, off: <InlineReference monospace>octoboardd browser off</InlineReference> }} />
      : <Message id="settings.remoteAccess.leadRemoteApp" />}</SettingsLead>;
  return (
    <>
      {direct || mcp || !controls.local ? overview : sshLead}
      {direct || mcp ? (
        <Tabs variant="underline" selectedKey={selected} disabledKeys={tabs.filter((item) => !item.shown).map((item) => item.id)}
          onSelectionChange={(key) => setTab(key === "mcp" ? "mcp" : key === "ssh" ? "ssh" : "direct")} className="gap-0">
          <TextTabStrip label={t("settings.section.access")} underline="hairline" tabs={tabs} />
          {direct && <SettingsTabPanel id="direct">{controls.local && <div className="pt-4">{directLead}</div>}{directRows}</SettingsTabPanel>}
          <SettingsTabPanel id="ssh">{controls.local && <div className="pt-4">{sshLead}</div>}{accessRows}</SettingsTabPanel>
          {mcp && <SettingsTabPanel id="mcp"><div className="pt-4">{mcpLead}</div>{mcpRows}</SettingsTabPanel>}
        </Tabs>
      ) : accessRows}
      {/* Announce changes made in System Settings when the user returns to the window. */}
      <AttendedStatusAnnouncer text={loginOn === undefined ? undefined : t(loginOn ? sshServer.announcedOn : sshServer.announcedOff)} />
    </>
  );
}
