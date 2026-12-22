// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, expect, it, vi } from "vitest";

import { errorAlerts } from "../../components/alerts/errorAlerts";
import { AFTER_FOCUS_MOVE_DELAY_MS, READ_TIME_MS } from "../../components/announce/StatusAnnouncer";
import { CodedError } from "../../errors/codedError";
import { SAMPLE_MODEL_FAMILIES } from "../../fixtures/agentModels";
import { FIXTURE_PROVIDERS } from "../../fixtures/fixtureProviders";
import { LanguageProvider } from "../../i18n/react";
import { partSelector } from "../../primitives";
import type { ClientRequestBody, ModelProviderFamilies, ModelsUnavailable } from "../../protocol";
import { acknowledgeAllAlerts } from "../../test/alertQueue";
import { fakeTimers, runOutTimers } from "../../test/clock";
import { daemonError } from "../../test/daemonError";
import { withoutIsolates } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { AgentProviderSettings } from "./AgentProviderSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DEFAULTS = { agent_model_haiku: "same_family", agent_model_sonnet: "same_family", agent_model_opus: "same_family", agent_model_fable: "same_family" };
const HEADING = "Models for Claude subagents";

type Reply = { providers: ModelProviderFamilies[]; unavailable?: ModelsUnavailable; held?: Promise<void> };

/** OpenCode's settings over a daemon that answers each `list_model_families` with the next of `replies` (the last one
 * for good), once its `held` settles, or never where there is none; the values in effect are `values` over the defaults. */
function mount(replies: Reply[], values: Partial<typeof DEFAULTS> = {}) {
  const left = [...replies];
  const request = vi.fn(async (body: ClientRequestBody) => {
    if (body.type === "list_model_families") {
      const reply = left.length > 1 ? left.shift() : left[0];
      if (!reply) return new Promise<never>(() => {});
      await reply.held;
      return { type: "model_families" as const, id: null, agent: body.agent, providers: reply.providers, unavailable: reply.unavailable ?? null };
    }
    if (body.type !== "set_provider_setting") throw new Error(`unexpected ${body.type}`);
    daemon.store.setState(({ settings }) => ({ settings: { ...settings, provider_settings: { opencode: { ...settings.provider_settings.opencode, [body.setting]: body.value ?? "same_family" } } } }));
    return { type: "ack" as const, id: null };
  });
  const daemon = testDaemon({ state: { providers: FIXTURE_PROVIDERS }, request });
  daemon.store.setState(({ settings }) => ({ settings: { ...settings, provider_settings: { opencode: { ...DEFAULTS, ...values } } } }));
  return { container: mountHost(<LanguageProvider><AgentProviderSettings agent="opencode" /></LanguageProvider>, { daemon }), request, daemon };
}

const press = (element: HTMLElement) => act(async () => { element.focus(); element.click(); });
const dialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((element) => element.textContent!.includes(HEADING))!;
const triggers = () => [...dialog().querySelectorAll<HTMLButtonElement>(partSelector.selectTrigger)];
const list = () => document.querySelector<HTMLElement>('[role="listbox"]')!;
const options = () => [...list().querySelectorAll<HTMLElement>('[role="option"]')];
const field = () => document.querySelector<HTMLInputElement>('input[aria-label="Search model families"]')!;
const asked = (request: ReturnType<typeof mount>["request"], type: ClientRequestBody["type"]) => request.mock.calls.map(([body]) => body).filter((body) => body.type === type);

async function open(container: HTMLElement) {
  await press([...container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent!.startsWith("Edit"))!);
}

async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
});

it("asks for the families only once the dialog opens, and locks the selects on their values meanwhile", async () => {
  const { container, request } = mount([], { agent_model_opus: "openai/gpt-sol" });
  expect(request).not.toHaveBeenCalled();
  await open(container);
  expect(asked(request, "list_model_families")).toEqual([{ type: "list_model_families", agent: "opencode" }]);
  expect(triggers().map((trigger) => trigger.textContent)).toEqual(["Same Claude family", "Same Claude family", "openai/gpt-sol", "Same Claude family"]);
  expect(triggers().every((trigger) => trigger.disabled && trigger.getAttribute("aria-busy") === "true")).toBe(true);
});

it("lists the fixed choices, then the families under their providers, and saves the one chosen by provider and family", async () => {
  const { container, request } = mount([{ providers: SAMPLE_MODEL_FAMILIES }]);
  await open(container);
  expect(dialog().textContent).toContain("Model family");
  await press(triggers()[0]!);
  expect(options().slice(0, 3).map((option) => option.textContent)).toEqual(["Same Claude family", "Same as the starting agent", "claude-fable"]);
  const groups = [...list().querySelectorAll<HTMLElement>('[role="group"]')];
  expect(groups.map((group) => document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent)).toEqual(["anthropic", "openai", "openrouter"]);
  await press(options().find((option) => option.dataset.key === "openrouter/claude-haiku")!);
  expect(asked(request, "set_provider_setting")).toEqual([{ type: "set_provider_setting", agent: "opencode", setting: "agent_model_haiku", value: "openrouter/claude-haiku" }]);
  expect(triggers()[0]!.textContent).toBe("openrouter/claude-haiku");
});

it("narrows the list by provider or family, says when nothing matches, and starts each search empty", async () => {
  const { container } = mount([{ providers: SAMPLE_MODEL_FAMILIES }]);
  await open(container);
  await press(triggers()[0]!);
  await type("anthropic");
  expect(options().map((option) => option.textContent)).toEqual(["claude-fable", "claude-haiku", "claude-opus", "claude-sonnet"]);
  await type("OPUS");
  expect(options().map((option) => option.dataset.key)).toEqual(["anthropic/claude-opus", "openrouter/claude-opus"]);
  await type("zzz");
  expect(options()).toEqual([]);
  expect(document.body.textContent).toContain("No matching model families");
  await type("opus");
  await press(options()[0]!);
  await press(triggers()[1]!);
  expect(field().value).toBe("");
  expect(options().length).toBeGreaterThan(20);
});

it("keeps a chosen family the account no longer offers, marked unavailable", async () => {
  const { container, request } = mount([{ providers: SAMPLE_MODEL_FAMILIES }], { agent_model_fable: "acme/tall" });
  await open(container);
  expect(triggers()[3]!.textContent).toMatch(/^acme\/tall.*Unavailable$/);
  await press(triggers()[3]!);
  const chosen = options().filter((option) => option.getAttribute("aria-selected") === "true");
  expect(chosen.map((option) => option.dataset.key)).toEqual(["acme/tall"]);
  expect(asked(request, "set_provider_setting")).toEqual([]);
});

it("says that the account offers no families, leaving the fixed choices", async () => {
  const { container } = mount([{ providers: [] }]);
  await open(container);
  expect(dialog().textContent).toContain("account offers no model families to choose from.");
  await press(triggers()[0]!);
  expect(options()).toHaveLength(2);
});

const UNREAD: Reply = { providers: [], unavailable: { code: "models_timed_out", params: { agent: "OpenCode" }, message: "OpenCode did not answer" } };
const mark = () => dialog().querySelector<HTMLButtonElement>('button[aria-label="Could not load the models"]');
const tryAgain = () => press([...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Try again")!);
/** What the dialog's status regions hold. */
const said = () => [...dialog().querySelectorAll('[role="status"]')].map((region) => withoutIsolates(region.textContent)).filter(Boolean);
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

it("marks families that could not be read, calls no chosen one unavailable, and reads them again on request", async () => {
  const { container, request } = mount([UNREAD, { providers: SAMPLE_MODEL_FAMILIES }], { agent_model_fable: "openai/gpt-sol" });
  await open(container);
  expect(triggers()[3]!.textContent).toBe("openai/gpt-sol");
  expect(triggers()[3]!.disabled).toBe(false);
  await press(mark()!);
  await tryAgain();
  expect(asked(request, "list_model_families")).toHaveLength(2);
  expect(mark()).toBeNull();
});

it("keeps the mark while the families are read again, then hands its focus to the first select", async () => {
  fakeTimers();
  let answer!: () => void;
  const { container } = mount([UNREAD, { providers: SAMPLE_MODEL_FAMILIES, held: new Promise<void>((resolve) => { answer = resolve; }) }]);
  await open(container);
  // The opening's own focus move, then the popover's, are over.
  await wait(1000);
  await press(mark()!);
  await wait(1000);
  await tryAgain();
  await wait(1000);
  expect(triggers().every((trigger) => trigger.disabled)).toBe(true);
  expect(mark()).not.toBeNull();
  expect(document.activeElement).toBe(mark());
  await act(async () => answer());
  expect(mark()).toBeNull();
  expect(document.activeElement).toBe(triggers()[0]);
});

it("keeps focus on the mark where the families could not be read again", async () => {
  fakeTimers();
  const { container } = mount([UNREAD, UNREAD]);
  await open(container);
  // The opening's own focus move, then the popover's, are over.
  await wait(1000);
  await press(mark()!);
  await wait(1000);
  await tryAgain();
  await wait(1000);
  expect(document.activeElement).toBe(mark());
});

it("says a failure again where Try again fails at once in the same words", async () => {
  fakeTimers();
  const { container } = mount([UNREAD]);
  const sentence = "OpenCode took too long to list its models.";
  await open(container);
  for (let answer = 0; answer < 3; answer += 1) {
    if (answer > 0) {
      await press(mark()!);
      await tryAgain();
    }
    expect(said()).toEqual([]);
    await wait(AFTER_FOCUS_MOVE_DELAY_MS + 100);
    expect(said().map((text) => text!.trim())).toEqual([sentence]);
    await wait(READ_TIME_MS);
  }
});

it("says that the families are loading only once the opening's focus move has been spoken", async () => {
  fakeTimers();
  const { container } = mount([]);
  await open(container);
  await wait(AFTER_FOCUS_MOVE_DELAY_MS - 100);
  expect(said()).toEqual([]);
  await wait(200);
  expect(said()).toEqual(["Loading the models this agent offers…"]);
});

it("says once that the account offers no families, in a region apart from the line that shows it", async () => {
  fakeTimers();
  const { container } = mount([{ providers: [] }]);
  await open(container);
  expect(said()).toEqual([]);
  await wait(AFTER_FOCUS_MOVE_DELAY_MS + 100);
  expect(said()).toEqual(["The OpenCode account offers no model families to choose from."]);
  await wait(READ_TIME_MS);
  expect(said()).toEqual([]);
});

it("names the choice the explanation is about by its own label, as a reference", async () => {
  const { container } = mount([{ providers: [] }]);
  await open(container);
  const reference = [...dialog().querySelectorAll<HTMLElement>("p [data-inline-reference]")].find((element) => element.textContent === "Same Claude family")!;
  expect(reference.dir).toBe("auto");
  expect(reference.querySelector("code")).toBeNull();
});

it("has no Edit button and asks for no families over a daemon that does not serve the settings", () => {
  const request = vi.fn(async () => ({ type: "ack" as const, id: null }));
  const providers = FIXTURE_PROVIDERS.map((provider) => (provider.id === "opencode" ? { ...provider, settings: provider.settings.filter(({ kind }) => kind.type !== "model_family") } : provider));
  const daemon = testDaemon({ state: { providers }, request });
  const container = mountHost(<LanguageProvider><AgentProviderSettings agent="opencode" /></LanguageProvider>, { daemon });
  expect(container.querySelector('input[role="switch"]')).not.toBeNull();
  expect([...container.querySelectorAll("button")].filter((button) => button.textContent!.startsWith("Edit"))).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ["the daemon answers that it could not read them", [UNREAD, { providers: SAMPLE_MODEL_FAMILIES }], false],
  ["the request is refused", [{ providers: SAMPLE_MODEL_FAMILIES }], true],
])("marks the column with the reason and Try again where %s", async (_name, replies, refused) => {
  fakeTimers();
  const { container, request } = mount(replies);
  if (refused) request.mockRejectedValueOnce(daemonError("models_timed_out", { agent: "OpenCode" }));
  await open(container);
  expect(triggers().every((trigger) => !trigger.disabled)).toBe(true);
  await press(mark()!);
  expect(withoutIsolates(document.body.textContent)).toContain("OpenCode took too long to list its models.");
  await tryAgain();
  expect(asked(request, "list_model_families")).toHaveLength(2);
  expect(mark()).toBeNull();
  await press(triggers()[0]!);
  expect(options().length).toBeGreaterThan(2);
});

it("goes on loading where the connection is lost under the reading, and asks again once it is back", async () => {
  fakeTimers();
  const { container, request, daemon } = mount([{ providers: SAMPLE_MODEL_FAMILIES }]);
  request.mockRejectedValueOnce(new CodedError("The connection closed.", "connection_closed", {}));
  await open(container);
  expect(mark()).toBeNull();
  expect(triggers().every((trigger) => trigger.disabled)).toBe(true);
  await act(async () => daemon.store.setState(({ snapshotEpoch }) => ({ snapshotEpoch: snapshotEpoch + 1 })));
  expect(asked(request, "list_model_families")).toHaveLength(2);
  expect(triggers().every((trigger) => !trigger.disabled)).toBe(true);
});

it("ignores an answer that arrives after the dialog closed, and asks again as it reopens", async () => {
  fakeTimers();
  let answer!: () => void;
  const { container, request } = mount([{ ...UNREAD, held: new Promise<void>((resolve) => { answer = resolve; }) }]);
  await open(container);
  await press(dialog().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!);
  runOutTimers();
  expect(dialog()).toBeUndefined();
  request.mockImplementationOnce(() => new Promise<never>(() => {}));
  await open(container);
  expect(asked(request, "list_model_families")).toHaveLength(2);
  await act(async () => answer());
  expect(mark()).toBeNull();
  expect(triggers().every((trigger) => trigger.disabled)).toBe(true);
});

it("keeps the stored family where a choice could not be saved, and raises an alert", async () => {
  fakeTimers();
  const { container, request } = mount([{ providers: SAMPLE_MODEL_FAMILIES }], { agent_model_haiku: "openai/gpt-sol" });
  await open(container);
  request.mockRejectedValueOnce(new Error("save refused"));
  await press(triggers()[0]!);
  await press(options().find((option) => option.dataset.key === "openrouter/claude-haiku")!);
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  acknowledgeAllAlerts();
  expect(triggers()[0]!.textContent).toBe("openai/gpt-sol");
});

it("restores the default of a chosen family, one no longer offered included, and then has nothing to restore", async () => {
  fakeTimers();
  const { container, request } = mount([{ providers: SAMPLE_MODEL_FAMILIES }], { agent_model_fable: "acme/tall" });
  await open(container);
  const restore = [...dialog().querySelectorAll("button")].find((button) => button.textContent === "Restore defaults")!;
  expect(restore.getAttribute("aria-disabled")).toBeNull();
  await press(restore);
  expect(asked(request, "set_provider_setting")).toEqual([{ type: "set_provider_setting", agent: "opencode", setting: "agent_model_fable", value: null }]);
  expect(triggers()[3]!.textContent).toBe("Same Claude family");
  expect(restore.getAttribute("aria-disabled")).toBe("true");
});
