import React, { useId } from "react";

import { useT } from "../i18n/react";
import { ACCENT_COLORS, accentColor, type AccentColor } from "../preferences/accentColor";
import { ColorSwatch, ColorSwatchPicker } from "../primitives";
import { SettingRow } from "./SettingRow";

const swatches = (Object.keys(ACCENT_COLORS) as AccentColor[]).map((entry) => ({ entry, hex: ACCENT_COLORS[entry] }));

export function AccentColorSetting(): React.ReactElement {
  const t = useT();
  const labelId = useId();
  const color = accentColor.useValue();
  return (
    <SettingRow searchId="accent-color" label={<span id={labelId}>{t("settings.accentColor.label")}</span>} description={t("settings.accentColor.description")}>
      <ColorSwatchPicker
        labelledBy={labelId}
        className="gap-1.5 p-1"
        value={ACCENT_COLORS[color]}
        onChange={(picked) => {
          const chosen = swatches.find(({ hex }) => hex === picked);
          if (chosen) accentColor.set(chosen.entry);
        }}
      >
        {swatches.map(({ entry, hex }) => (
          <ColorSwatch key={hex} color={hex} label={t(`settings.accentColor.${entry}`)} swatchClassName="session-colour-ring" />
        ))}
      </ColorSwatchPicker>
    </SettingRow>
  );
}
