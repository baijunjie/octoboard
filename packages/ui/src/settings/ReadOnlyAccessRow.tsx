import React from "react";

import { StatusBadge } from "../components/status/StatusBadge";
import type { PlainMessageKey } from "../i18n/catalog";
import { useT } from "../i18n/react";
import type { Received, RemoteAccessState } from "../protocol";
import { knownValues } from "../values/knownValue";
import type { SettingsSearchId } from "./settingsSearch";
import { SettingRow } from "./SettingRow";

const STATE_BADGES: Record<RemoteAccessState, { color: "success" | "danger" | "default"; text: PlainMessageKey }> = {
  serving: { color: "success", text: "settings.remoteAccess.readOnly.state.on" },
  off: { color: "default", text: "settings.remoteAccess.readOnly.state.off" },
  failed: { color: "danger", text: "settings.remoteAccess.readOnly.state.failed" },
};

const isKnownState = knownValues<RemoteAccessState>({ off: true, serving: true, failed: true });

/**
 * The row that shows one way in of the computer a remote window is connected to, where the section is read-only: its
 * name, what it allows (`description`) and, in place of the Allow switch, its state as a badge: On, Off or Not working
 * (`state`, the daemon's own; the reason is the alert under the row). Nothing in it changes the access, as the owner key
 * the window is connected with may not (and turning it off would cut the window itself). `state` is omitted for a way in
 * that is no setting and has no state to show, and a state this build does not know (a later daemon's) shows no badge.
 */
export function ReadOnlyAccessRow({ searchId, label, description, state }: {
  searchId?: SettingsSearchId;
  label: string;
  description?: React.ReactNode;
  state?: Received<RemoteAccessState>;
}): React.ReactElement {
  const t = useT();
  const badge = isKnownState(state) ? STATE_BADGES[state] : undefined;
  return (
    <SettingRow compact searchId={searchId} label={label} description={description}>
      {badge && (
        <StatusBadge size="lg" color={badge.color} variant="soft" separated={false}>
          {t(badge.text)}
        </StatusBadge>
      )}
    </SettingRow>
  );
}
