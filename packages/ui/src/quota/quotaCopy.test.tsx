// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished } from "vitest";

import { currentLanguage, setLanguage, t } from "../i18n/language";
import type { QuotaWindow } from "../protocol";
import { TEST_PROVIDERS } from "../test/testProviders";
import { QuotaWindowName } from "./quotaCopy";
import { quotaNaming, quotaWindowLabel } from "../accounts/quotaFormat";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each(["en", "zh-CN", "ar"] as const)("keeps the rich quota window name the plain one in words (%s)", (language) => {
  const before = currentLanguage();
  setLanguage(language);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); setLanguage(before); });
  for (const kind of ["session", "weekly", "credit_period", "weekly_model", "session_model"] as const) {
    const model = kind === "weekly_model" || kind === "session_model";
    const window: QuotaWindow = { kind, label: model ? "model/中文" : null, used_percent: 100, resets_at: 7200000, window_minutes: null };
    const naming = quotaNaming({ agent: "claude", windows: [window] }, TEST_PROVIDERS);
    const bare = (text: string) => text.replace(/[⁨⁩]/g, "");
    act(() => root.render(<QuotaWindowName naming={naming} window={window} t={t} />));
    expect(container.textContent).toBe(bare(quotaWindowLabel(t, naming, window)));
    expect(container.querySelectorAll("code")).toHaveLength(Number(model));
  }
});
