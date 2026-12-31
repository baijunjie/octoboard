// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { snapshotState } from "../../fixtures/builders";
import { createFixtureDaemon } from "../../fixtures/fixtureDaemon";
import { click, optionElements, pickerNamed, type } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { AddMarketplaceDialog } from "./AddMarketplaceDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(initialSource?: string) {
  const daemon = createFixtureDaemon({
    state: snapshotState({}),
    extensions: { addable: { "acme/agent-plugins": { name: "acme-plugins", format: "claude" } } },
  });
  const onAdded = vi.fn();
  mountHost(<AddMarketplaceDialog initialSource={initialSource} onAdded={onAdded} onClose={() => {}} />, { daemon });
  await settle();
  return { daemon, onAdded };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const add = () => [...dialog().querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === "Add");

it("adds the marketplace the source names, detecting its format, and hands it to the owner", async () => {
  const { daemon, onAdded } = await mount();
  type(dialog().querySelector<HTMLInputElement>("input")!, "acme/agent-plugins");
  await click(add());
  await settle();
  const [added] = (await daemon.request({ type: "list_extension_marketplaces" })).marketplaces;
  expect(added).toMatchObject({ name: "acme-plugins", format: "claude", source: "acme/agent-plugins" });
  expect(onAdded).toHaveBeenCalledWith(added);
});

it("asks for a source before adding and sends nothing without one", async () => {
  const { daemon, onAdded } = await mount();
  await click(add());
  await settle();
  expect(dialog().textContent).toContain(messageText("en", "settings.extensions.marketplace.add.sourceRequired"));
  expect(onAdded).not.toHaveBeenCalled();
  expect((await daemon.request({ type: "list_extension_marketplaces" })).marketplaces).toEqual([]);
});

it("offers the formats of the agents that define one, named by their labels, after detecting automatically", async () => {
  await mount();
  await click(pickerNamed("Format"));
  expect(optionElements().map((option) => option.textContent)).toEqual(["Detect automatically", "Claude Code", "Codex"]);
});

it("offers choosing a local folder under the field, not a Browse button beside it", async () => {
  await mount();
  const names = [...dialog().querySelectorAll("button")].map((element) => element.textContent);
  expect(names).toContain("Choose a folder");
  expect(names).not.toContain("Browse");
  await click([...dialog().querySelectorAll("button")].find((element) => element.textContent === "Choose a folder"));
  await settle();
  expect(document.body.textContent).toContain("Choose a directory");
});

it("starts with the source it is given", async () => {
  await mount("acme/agent-plugins");
  expect(dialog().querySelector<HTMLInputElement>("input")!.value).toBe("acme/agent-plugins");
});
