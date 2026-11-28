// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { composerSendKey } from "../composer/composerSetting";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import type { ClientRequestBody } from "../protocol";
import { MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { ComposerSendKeySetting } from "./ComposerSendKeySetting";

function mount(host = MAC_HOST) {
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({ request: async (body) => (sent.push(body), { type: "ack", id: null }) });
  const container = mountHost(<ComposerSendKeySetting />, { daemon, platform: { kind: "browser", host } });
  const trigger = () => container.querySelector<HTMLElement>('button[aria-label="Send key"], [aria-label="Send key"] button')!;
  const choose = async (name: string) => {
    await act(async () => trigger().click());
    await act(async () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).find((option) => option.textContent?.includes(name))!.click());
  };
  return { sent, container, trigger, choose };
}

beforeEach(() => {
  localStorage.clear();
  composerSendKey.set("enter");
});
afterEach(() => {
  composerSendKey.set("enter");
  localStorage.clear();
});

describe("the send key setting", () => {
  it("is Enter by default, and says Shift Enter starts a new line", () => {
    const { container, trigger } = mount();
    expect(trigger().textContent).toContain("Enter");
    expect(container.textContent).toContain("\u2068Enter\u2069 sends the message and \u2068Shift Enter\u2069 starts a new line.");
  });

  it.each([
    ["a Mac", MAC_HOST, "⌘ Enter"],
    ["Windows", WINDOWS_HOST, "Ctrl Enter"],
  ])("offers Enter and the platform's modifier with Enter on %s", async (_name, host, primary) => {
    const { trigger } = mount(host);
    await act(async () => trigger().click());
    expect(Array.from(document.body.querySelectorAll('[role="option"]'), (option) => option.textContent)).toEqual(["Enter", primary]);
  });

  it("changes the send key for this client alone, kept in its own storage and never sent to the daemon", async () => {
    const { choose, sent, container } = mount();
    await choose("⌘ Enter");
    expect(composerSendKey.get()).toBe("primary_enter");
    expect(localStorage.getItem(PREFERENCE_KEYS.composerSendKey)).toBe("primary_enter");
    expect(container.textContent).toContain("\u2068⌘ Enter\u2069 sends the message and \u2068Enter\u2069 starts a new line.");
    await choose("Enter");
    expect(composerSendKey.get()).toBe("enter");
    expect(localStorage.getItem(PREFERENCE_KEYS.composerSendKey)).toBeNull();
    expect(sent).toEqual([]);
  });

  it("shows the key the preference holds", () => {
    composerSendKey.set("primary_enter");
    expect(mount().trigger().textContent).toContain("⌘ Enter");
  });
});
