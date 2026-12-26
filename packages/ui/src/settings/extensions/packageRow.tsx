import React from "react";

import { raiseError } from "../../components/alerts/raiseError";
import { StatusBadge } from "../../components/status/StatusBadge";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import type { ExtensionPackage, ExtensionRule } from "../../protocol";
import { useDaemon, useDaemonStore, useProviders } from "../../store";
import { SettingSwitch } from "../SettingRow";
import { updatable } from "./extensionModel";
import { ruleWords, wordedKind } from "./extensionWords";
import { PressableListRow } from "./PressableListRow";

// The parts of a row that the lists of skills, plugins and connectors share.

/** Whether `text` holds every word of `query`, without regard to case; any text holds an empty query. */
export function textMatches(query: string, ...texts: (string | undefined)[]): boolean {
  const haystack = texts.join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/u).every((word) => haystack.includes(word));
}

/** What a package's automatic updates and rules say, under its one-line summary: the rules under their label, one a
 * line, or that there are none. */
export function PackageDetails({ pkg, rules }: { pkg: ExtensionPackage; rules: readonly ExtensionRule[] | undefined }): React.ReactElement {
  const t = useT();
  const workspaces = useDaemonStore((s) => s.workspaces);
  const providers = useProviders();
  return (
    <>
      {updatable(pkg) && pkg.auto_update && <span>{t("settings.extensions.autoUpdate.on")}</span>}
      {rules !== undefined && rules.length === 0 && <span>{t("settings.extensions.rules.reachesNone")}</span>}
      {rules !== undefined && rules.length > 0 && (
        <span className="flex gap-1">
          <span className="shrink-0">{t("settings.extensions.rules.label")}</span>
          <span className="flex min-w-0 flex-col gap-0.5">
            {rules.map((rule, index) => <span key={index} dir="auto">{ruleWords(t, rule, workspaces, providers)}</span>)}
          </span>
        </span>
      )}
    </>
  );
}

/** The frame of a row of the skills, plugins and connectors lists, a `PressableListRow` that calls `onOpen` when pressed (the
 * files of a package or of a plugin's skill, Edit for a connector), named `label` where given, else for opening the files
 * of `name`: `name` with its badges, one line of where it came from and what it is, each clipped, the details under it
 * where there are any, and the row's switch (`children`) and menu at its end. A row with no menu keeps the menu's column
 * with a spacer the size of its trigger, so the switches of one list form one column. */
export function ExtensionRow({ rowKey, label, name, badges, source, sourceDir = "auto", description, details, menu, onOpen, children }: {
  rowKey: string;
  /** The press area's name; the files of `name` where absent. */
  label?: string;
  name: string;
  badges: React.ReactNode;
  source: string;
  /** The source's direction: a command line or URL reads left to right whatever the language. */
  sourceDir?: "auto" | "ltr";
  description: string | undefined;
  details?: React.ReactNode;
  menu?: React.ReactNode;
  onOpen: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const t = useT();
  return (
    <PressableListRow
      motionKey={rowKey}
      label={label ?? t("settings.extensions.files.openLabel", { name: isolate(name) })}
      name={name}
      badges={badges}
      below={
        <span className="flex flex-col gap-0.5">
          {/* Each text clips on its own, with its own tooltip: the source gives way last of the two, within a share of
              the line. */}
          <span className="flex min-w-0 items-baseline gap-1.5">
            {source && <span className="flex max-w-[45%] shrink-0"><FadeOverflow as="span" dir={sourceDir} className="min-w-0" titleWhenClipped={source}>{source}</FadeOverflow></span>}
            {description && (
              <>
                {source && <span aria-hidden="true">·</span>}
                <span className="flex min-w-0 flex-1"><FadeOverflow as="span" dir="auto" className="min-w-0" titleWhenClipped={description}>{description}</FadeOverflow></span>
              </>
            )}
          </span>
          {details}
        </span>
      }
      onPress={onOpen}
    >
      {children}
      {menu ?? <span aria-hidden="true" className="row-icon-control shrink-0" />}
    </PressableListRow>
  );
}

/** The switch that turns a package on or off, at the end of its row; a failure is the error alert. */
export function PackageSwitch({ pkg }: { pkg: ExtensionPackage }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  return (
    <SettingSwitch
      label={t("settings.extensions.enabled.label", { name: isolate(pkg.name) })}
      isSelected={pkg.enabled}
      tooltip={t(pkg.enabled ? "settings.extensions.switch.disable" : "settings.extensions.switch.enable")}
      onChange={(enabled) =>
        request({ type: "set_extension_enabled", extension: pkg.id, enabled }).catch((error: unknown) => {
          raiseError(error, { title: t(`settings.extensions.enabled.failedTitle.${wordedKind(pkg)}`) });
        })}
    />
  );
}

/** The badge a package turned off carries after its name. */
export function DisabledBadge(): React.ReactElement {
  const t = useT();
  return <StatusBadge variant="soft">{t("settings.extensions.disabled.badge")}</StatusBadge>;
}

/** Whether one MCP server of a plugin is turned off on its own (whatever the plugin's own switch says). */
export const serverTurnedOff = (pkg: ExtensionPackage, server: string): boolean => (pkg.disabled_servers ?? []).includes(server);

/** The switch that turns one MCP server of a plugin on or off, at the end of its row on the Connectors tab: as a skill's
 * switch, it shows off, cannot be changed and says why while the plugin is off. A failure is the error alert. */
export function PluginServerSwitch({ pkg, server }: { pkg: ExtensionPackage; server: string }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  return (
    <SettingSwitch
      label={t("settings.extensions.server.enabledLabel", { name: isolate(server) })}
      isSelected={pkg.enabled && !serverTurnedOff(pkg, server)}
      tooltip={t(serverTurnedOff(pkg, server) ? "settings.extensions.switch.enable" : "settings.extensions.switch.disable")}
      unavailable={pkg.enabled ? "" : t("settings.extensions.server.pluginOff", { plugin: isolate(pkg.name) })}
      onChange={(enabled) =>
        request({ type: "set_extension_enabled", extension: pkg.id, server, enabled }).catch((error: unknown) => {
          raiseError(error, { title: t("settings.extensions.enabled.failedTitle.pluginServer") });
        })}
    />
  );
}
