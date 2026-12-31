import React, { useState } from "react";

import { idWords } from "../../agents/providers";
import { alertAppDataFailure } from "../../components/alerts/raiseError";
import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { OptionSelect, type Option } from "../../components/form/OptionSelect";
import { ProviderName } from "../../components/text/ProviderName";
import { appDataRecovery } from "../../errors/errorRecovery";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { Agent, SettingDescriptor, SettingKind } from "../../protocol";
import { useDaemon, useDaemonStore } from "../../store";
import { useSettingCopy } from "./providerSettingCopy";

type Choice = Extract<SettingKind, { type: "choice" }>["choices"][number];

export interface ChoiceProps {
  agent: Agent;
  descriptor: SettingDescriptor;
  choices: Choice[];
  defaultValue: string | undefined;
}

/** A choice setting's select: the setting's declared choices, saved when selected, with inherited native behavior before
 * them for a setting that has no default (`defaultValue`), which is one that can be left unset. A choice the schema marks
 * `confirm` is saved only once its confirmation dialog is accepted; cancelling leaves the stored value as it was. It is
 * named by `label`, which it draws in the first of the two columns of a parent grid with `besideLabel`, and otherwise
 * leaves to the row it is in to show. */
export function ChoiceSelect({ agent, descriptor, choices, defaultValue, label, besideLabel = false }: ChoiceProps & { label: string; besideLabel?: boolean }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const copy = useSettingCopy(agent, descriptor.id);
  const stored = useDaemonStore((s) => s.settings.provider_settings[agent]?.[descriptor.id]);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string>();
  const heading = copy.text("heading") ?? label;
  const save = (value: string | null) => request({ type: "set_provider_setting", agent, setting: descriptor.id, value });
  const choiceLabel = (value: string) => copy.text(`choice.${value}`) ?? idWords(value);
  const option = (value: string, label: string): Option<string> => {
    const description = copy.text(value === "inherit" ? "inheritSummary" : `choice.${value}.summary`)
      ?? copy.text(value === "inherit" ? "inheritDescription" : `choice.${value}.description`);
    const base = { value, label, isDisabled: busy };
    return description ? { ...base, detail: description, reason: { state: description } } : base;
  };
  const choose = (picked: string) => {
    if (picked !== "inherit" && choices.find((choice) => choice.value === picked)?.confirm) {
      setConfirming(picked);
      return;
    }
    setBusy(true);
    void save(picked === "inherit" ? null : picked)
      .catch(alertAppDataFailure(copy.saveFailedTitle()))
      .finally(() => setBusy(false));
  };
  // The trigger must stay focusable while the popover returns keyboard focus after selection.
  return (
    <>
      <OptionSelect<string>
        hideLabel={!besideLabel}
        besideLabel={besideLabel}
        label={label}
        value={typeof stored === "string" ? stored : defaultValue ?? "inherit"}
        onChange={choose}
        options={[
          ...(defaultValue === undefined ? [option("inherit", copy.text("inherit") ?? t("settings.accounts.setting.inherit"))] : []),
          ...choices.map((choice) => option(choice.value, choiceLabel(choice.value))),
        ]}
      />
      {confirming !== undefined && (
        <ConfirmDialog
          lending="local"
          title={copy.text(`confirm.${confirming}.title`) ?? choiceLabel(confirming)}
          message={<p>{copy.node(`confirm.${confirming}.consequence`) ?? copy.node(`confirm.${confirming}.message`) ?? <Message id="settings.accounts.setting.confirmMessage" params={{ setting: <InlineReference dir="auto" wrap>{heading}</InlineReference>, choice: <InlineReference dir="auto" wrap>{choiceLabel(confirming)}</InlineReference>, agent: <ProviderName agent={agent} /> }} />}</p>}
          confirmLabel={choiceLabel(confirming)}
          destructive
          errorTitle={copy.saveFailedTitle()}
          errorRecovery={appDataRecovery}
          onConfirm={async () => {
            await save(confirming);
            setConfirming(undefined);
          }}
          onCancel={() => setConfirming(undefined)}
        />
      )}
    </>
  );
}
