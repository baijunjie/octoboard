import React from "react";

import { useT } from "../i18n/react";
import { Slider } from "../primitives";
import {
  MAX_TERMINAL_SCROLL_SPEED,
  MIN_TERMINAL_SCROLL_SPEED,
  TERMINAL_SCROLL_SPEED_STEP,
  terminalScrollSpeed,
} from "../terminal/terminalScrollSpeed";
import { SettingRow } from "./SettingRow";

const PERCENT: Intl.NumberFormatOptions = { style: "percent" };

/** How fast the wheel and the trackpad scroll the terminals: a slider of the multiplier, shown as a percentage, named
 * by the row's label. Every move applies to the terminals at once. */
export function TerminalScrollSpeedSetting(): React.ReactElement {
  const t = useT();
  const speed = terminalScrollSpeed.useValue();
  return (
    <SettingRow fill searchId="terminal-scroll-speed" label={t("settings.terminalScrollSpeed.label")} description={t("settings.terminalScrollSpeed.description")}>
      <Slider
        label={t("settings.terminalScrollSpeed.label")}
        hideLabel
        value={speed}
        onChange={(next) => terminalScrollSpeed.set(next)}
        min={MIN_TERMINAL_SCROLL_SPEED}
        max={MAX_TERMINAL_SCROLL_SPEED}
        step={TERMINAL_SCROLL_SPEED_STEP}
        formatOptions={PERCENT}
        className="w-48 max-tablet:flex-1"
      />
    </SettingRow>
  );
}
