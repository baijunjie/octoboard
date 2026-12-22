import React, { useState } from "react";

import { idWords, modelFamilyOf } from "../../agents/providers";
import { alertAppDataFailure } from "../../components/alerts/raiseError";
import { type Option, OptionSelect } from "../../components/form/OptionSelect";
import { useT } from "../../i18n/react";
import type { Agent, SettingDescriptor, SettingKind } from "../../protocol";
import { useDaemon, useDaemonStore } from "../../store";
import { useSettingCopy } from "./providerSettingCopy";
import type { ModelFamilies } from "./useModelFamilies";

type FamilyKind = Extract<SettingKind, { type: "model_family" }>;

/** The select of a `model_family` setting, in the two columns of a parent grid: the setting's fixed choices, then the
 * families the account offers under the model provider each is from, all narrowed by a search field, as an account signed
 * in to a reseller of models has over a hundred. A family is named by its ids, as the agent names it. It is saved when
 * chosen. While the families are read the select is locked and shows the value in effect; a chosen family the account no
 * longer offers stays, marked unavailable, and is marked so only once the families are known. */
export function ModelFamilySelect({ agent, descriptor, kind, families, label }: {
  agent: Agent;
  descriptor: SettingDescriptor;
  kind: FamilyKind;
  families: ModelFamilies;
  label: string;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const copy = useSettingCopy(agent, descriptor.id);
  const stored = useDaemonStore((s) => s.settings.provider_settings[agent]?.[descriptor.id]);
  const [busy, setBusy] = useState(false);
  const value = typeof stored === "string" ? stored : kind.default;
  const fixed = kind.choices.map((choice): Option<string> => ({ value: choice.value, label: copy.text(`choice.${choice.value}`) ?? idWords(choice.value), isDisabled: busy }));
  const groups = families.providers.map(({ provider, families: ids }) => ({
    label: provider,
    labelDir: "ltr" as const,
    options: ids.map((family): Option<string> => ({ value: `${provider}/${family}`, label: family, fullLabel: `${provider}/${family}`, labelDir: "ltr", isDisabled: busy })),
  }));
  // Chosen, but not among what is offered: kept in the list, so that it is still the one selected.
  const kept: Option<string>[] = [...fixed, ...groups.flatMap(({ options }) => options)].some((option) => option.value === value)
    ? []
    : [{ value, label: value, labelDir: modelFamilyOf(value) ? "ltr" : undefined, isDisabled: busy, badge: families.status === "ready" ? t("dialog.agentSettings.modelUnavailable") : undefined }];
  const choose = (picked: string) => {
    if (picked === value) return;
    setBusy(true);
    void request({ type: "set_provider_setting", agent, setting: descriptor.id, value: picked })
      .catch(alertAppDataFailure(copy.saveFailedTitle()))
      .finally(() => setBusy(false));
  };
  return (
    <OptionSelect<string>
      besideLabel
      label={label}
      isLoading={families.status === "loading"}
      value={value}
      onChange={choose}
      options={[...fixed, ...kept]}
      groups={groups}
      search={{ label: t("settings.accounts.modelFamily.search"), emptyMessage: t("settings.accounts.modelFamily.noMatch") }}
    />
  );
}
