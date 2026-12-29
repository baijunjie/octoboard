import React from "react";
import { CircleCheck } from "lucide-react";
import { raiseError } from "../components/alerts/raiseError";
import { ExternalLink } from "../components/text/ExternalLink";
import { StatusBadge } from "../components/status/StatusBadge";
import { DOCS_LINKS } from "../format/docsLinks";
import { useDocsUrl } from "../components/hooks/useDocsUrl";
import { ActionableError } from "../errors/actionableError";
import type { PlainMessageKey } from "../i18n/catalog";
import { InlinePath, pathText } from "../i18n/InlinePath";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import { daemonOs } from "../i18n/platformTerms";
import { usePlatform } from "../platform/react";
import { Button } from "../primitives";
import { SettingRow } from "./SettingRow";
import { SettingsGroup } from "./SettingsGroup";
import type { SSH_SERVER_NAMES } from "./sshServerWords";
import { sshServerNames, sshServerWords } from "./sshServerWords";

/** What the SSH server sentences take (see `SSH_SERVER_NAMES`), as `V`. */
type SshParams<V> = Record<"path" | keyof typeof SSH_SERVER_NAMES, V>;

export function SshLoginGroup({ loginOn, readOnly, details, browserPort }: {
  loginOn?: boolean;
  readOnly: boolean;
  details: boolean;
  browserPort: boolean;
}): React.ReactElement | null {
  const t = useT();
  const turnOffPasswordUrl = useDocsUrl(DOCS_LINKS.turnOffPasswordSignIn);
  const { remoteLogin } = usePlatform();
  // The SSH server words are for the computer the daemon runs on, which in a remote window shows no such row.
  const sshServer = sshServerWords(daemonOs());
  // The SSH server sentences' names and path, as chips and a breadcrumb where they show, as text where they are read
  // out (the error's message). Every sentence is given the same names, which the one that has no use for a name ignores.
  const chip = (key: PlainMessageKey) => <InlineReference dir="auto" wrap>{t(key)}</InlineReference>;
  function sshParams(sentence: keyof typeof sshServer.paths, rich: true): SshParams<React.ReactNode>;
  function sshParams(sentence: keyof typeof sshServer.paths, rich: false): SshParams<string>;
  function sshParams(sentence: keyof typeof sshServer.paths, rich: boolean): SshParams<React.ReactNode> {
    const steps = sshServer.paths[sentence].map((key) => t(key));
    return { path: rich ? <InlinePath steps={steps} /> : pathText(steps), ...(rich ? sshServerNames(chip) : sshServerNames((key) => t(key))) };
  }

  const openRemoteLoginSettings = async () => {
    if (!remoteLogin) return;
    try {
      await remoteLogin.openSystemSettings();
    } catch (cause) {
      raiseError(new ActionableError(t(sshServer.openFailed, sshParams("openFailed", false)), "none", { cause }), {
        title: t("settings.remoteAccess.remoteLogin.openFailedTitle"),
        content: <Message id={sshServer.openFailed} params={sshParams("openFailed", true)} />,
      });
    }
  };

  const passwordRow = details && (
    <SettingRow searchId="remote-access.password" label={t("settings.remoteAccess.password.label")} description={t(readOnly ? "settings.remoteAccess.password.descriptionThere" : "settings.remoteAccess.password.description")}>
      <ExternalLink href={turnOffPasswordUrl} appearance="button" size="sm">{t("settings.remoteAccess.password.guide")}</ExternalLink>
    </SettingRow>
  );

  const loginRow = !readOnly && <SettingRow
    compact={loginOn !== true}
    wrapControls={loginOn === true}
    searchId="remote-access.remote-login"
    label={t(sshServer.label)}
    status={loginOn !== true && (
      <Message id={loginOn === false ? sshServer.off : sshServer.unknown} params={sshParams(loginOn === false ? "off" : "unknown", true)} />
    )}
    description={t(browserPort ? "settings.remoteAccess.sshBoth" : "settings.remoteAccess.sshApp")}
  >
    <div className="flex flex-wrap items-center justify-end gap-2">
      {loginOn === true && (
        <StatusBadge size="lg" color="success" variant="soft" separated={false} className="inline-flex items-center gap-1">
          <CircleCheck size={16} />
          {t("settings.remoteAccess.remoteLogin.on")}
        </StatusBadge>
      )}
      <Button size="sm" variant="secondary" focusOnPress={false} onPress={() => void openRemoteLoginSettings()}>
        {t("settings.remoteAccess.remoteLogin.openSettings")}
      </Button>
    </div>
  </SettingRow>;
  if (readOnly && !details) return null;
  return <SettingsGroup title="settings.remoteAccess.group.login">{loginRow}{passwordRow}</SettingsGroup>;
}
