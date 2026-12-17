// @vitest-environment jsdom
import { expect, it } from "vitest";

import { LanguageProvider } from "../i18n/react";
import { mountHost } from "../test/mountHost";
import { ReadOnlyAccessRow } from "./ReadOnlyAccessRow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (state?: string) =>
  mountHost(<LanguageProvider><ReadOnlyAccessRow searchId="remote-access.remote-state" label="Allow remote access" description="Words" state={state} /></LanguageProvider>);

it.each([
  ["serving", "On"],
  ["off", "Off"],
  ["failed", "Not working"],
])("shows the daemon's state %s as the badge %s, with the row's name and words and no control", (state, badge) => {
  const container = row(state);
  const text = container.querySelector("[data-settings-search-id='remote-access.remote-state']")!.textContent!;
  expect(text).toContain("Allow remote access");
  expect(text).toContain("Words");
  expect(text).toContain(badge);
  expect(container.querySelector("button, input, [role=switch]")).toBeNull();
});

it("shows no badge for no state or for one a later daemon sends", () => {
  for (const state of [undefined, "starting"]) {
    const text = row(state).querySelector("[data-settings-search-id='remote-access.remote-state']")!.textContent!;
    expect(text).toBe("Allow remote accessWords");
  }
});
