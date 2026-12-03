import React from "react";

import { isAgentAdded } from "../agents/agents";
import { Message } from "../i18n/react";
import { useDaemonStore, useProviders } from "../store";

export function NativeMemoryNote(): React.ReactElement | null {
  const added = useDaemonStore((s) => s.settings.added_agents);
  const providers = useProviders().filter(({ id }) => isAgentAdded(added, id));
  const hasSwitchableMemory = providers.some(({ native_memory }) => native_memory === "switchable");
  const hasUnswitchableMemory = providers.some(({ native_memory }) => native_memory === "unswitchable");
  if (!hasSwitchableMemory && !hasUnswitchableMemory) return null;

  return (
    <>
      {hasSwitchableMemory && (
        <span className="block">
          <Message id="settings.memory.enabled.nativeMemory.turnedOff" />
        </span>
      )}
      {hasUnswitchableMemory && (
        <span className="block">
          <Message id="settings.memory.enabled.nativeMemory.kept" />
        </span>
      )}
    </>
  );
}
