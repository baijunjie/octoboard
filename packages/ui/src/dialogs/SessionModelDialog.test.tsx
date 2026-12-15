// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { consoleOf, projectOf, sessionOf } from "../fixtures/builders";
import type { Session } from "../protocol";
import { createStateStore, DaemonProvider, type Daemon } from "../store";
import { buttons, optionElements } from "../test/dom";
import { testDaemon } from "../test/testDaemon";
import { framesAsTimers, trackMountRefocus } from "../components/dialog/dialogTestSupport";
import { SessionModelDialog } from "./SessionModelDialog";
import { flushPromises } from "../test/clock";

vi.mock("../preferences/theme", () => ({ useOctoboardTheme: () => ({ resolved: "dark" }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const parentConsole = consoleOf("c-1", "Main");
const project = projectOf("p-1", parentConsole.id, "Search API", { launch: { claude: { model: "opus", effort: "high" } } });

async function mount(session: Session, models: "pending" | "unavailable" | "empty" | "listed" | "versioned" | "unknownSource" = "listed") {
  const request = vi.fn(async (body: { type: string; agent?: string; account?: string | null }) => {
    if (body.type !== "list_agent_models") return { type: "ack", id: null };
    if (models === "pending") return new Promise<never>(() => {});
    return { type: "agent_models", agent: body.agent, account: body.account ?? null, ...(models === "unavailable"
      ? { models: [], unavailable: { code: "models_binary_not_found", params: { binary: "claude" }, message: "claude was not found" } }
      : models === "empty" ? { models: [], unavailable: null }
        : models === "versioned" || models === "unknownSource" ? { ...(models === "unknownSource" && { default_model_source: "from_a_newer_daemon" }), models: [
          { id: "fable", name: "Fable", efforts: ["low", "max"], version: "Fable 5.1", available: true },
          { id: "opus", name: "Opus", efforts: ["low", "high"], version: "Opus 5.5", available: true },
        ], default_model: "fable", unavailable: null }
          : { models: [
            { id: "opus", name: "Opus", efforts: ["low", "high"] },
            { id: "sonnet", name: "Sonnet", efforts: ["low", "high"] },
          ], unavailable: null }) };
  });
  const daemon = testDaemon({
    state: {
      consoles: new Map([[parentConsole.id, parentConsole]]),
      projects: new Map([[project.id, project]]),
      sessions: new Map([[session.id, session]]),
    },
    request: request as Daemon["request"],
    showNotice: vi.fn(),
  });
  const { store } = daemon;
  const onClose = vi.fn();
  const onChangeModel = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<DaemonProvider value={daemon}><SessionModelDialog session={session} onClose={onClose} onChangeModel={onChangeModel} /></DaemonProvider>));
  const pastMountRefocus = trackMountRefocus();
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  await pastMountRefocus();
  await flushPromises();
  return { request, onClose, onChangeModel, store };
}

const confirm = () => buttons().find((button) => button.textContent === "Change model")!;
const picker = (name: string) => buttons().find((button) =>
  button.getAttribute("aria-labelledby")?.split(" ").some((id) => document.getElementById(id)?.textContent === name))!;

it("opens on Cancel while confirming is disabled until a value changes", async () => {
  framesAsTimers("pointer");
  await mount(sessionOf("s-1", parentConsole.id, project.id, "Fix search", "idle"));
  const cancel = buttons().find((button) => button.textContent === "Cancel")!;
  expect(document.activeElement).toBe(cancel);
  expect(cancel.hasAttribute("data-opening-focus")).toBe(true);
  expect(confirm().disabled).toBe(true);
});

it.each(["mark", "popover"] as const)("hands focus from the model-failure %s to Cancel when an account change removes it and locks both pickers", async (from) => {
  framesAsTimers("pointer");
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "idle");
  const { request, store } = await mount(session, "unavailable");
  const mark = document.querySelector<HTMLButtonElement>("button[data-status-mark]")!;
  if (from === "popover") {
    await act(async () => mark.click());
    expect(document.querySelector("[data-status-mark-popover]")!.contains(document.activeElement)).toBe(true);
  } else act(() => mark.focus());
  request.mockImplementation(async () => new Promise<never>(() => {}));
  await act(async () => store.setState({ sessions: new Map([[session.id, { ...session, account_id: "other" }]]) }));
  expect(document.querySelector("button[data-status-mark]")).toBeNull();
  expect(picker("Model").disabled).toBe(true);
  expect(picker("Reasoning effort").disabled).toBe(true);
  expect(document.activeElement).toBe(buttons().find((button) => button.textContent === "Cancel"));
});

it("starts on what the session runs with, waits for a change, and sends only what changed", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { effort: "low" });
  const { request, onClose, onChangeModel } = await mount(session);

  expect(document.body.textContent).toContain("It restarts with these settings and keeps its conversation. A turn in progress is interrupted and continues automatically when safe.");
  expect(picker("Model").textContent).toContain("Opus");
  expect(picker("Reasoning effort").textContent).toContain("low");
  expect(confirm().disabled).toBe(true);

  await act(async () => picker("Model").click());
  await act(async () => optionElements().find((option) => option.textContent === "Sonnet")!.click());
  // Changed and changed back is no change.
  await act(async () => picker("Reasoning effort").click());
  await act(async () => optionElements().find((option) => option.textContent === "high")!.click());
  await act(async () => picker("Reasoning effort").click());
  await act(async () => optionElements().find((option) => option.textContent === "low")!.click());
  await act(async () => confirm().click());

  // The dialog hands the change on and closes at once; the request itself is the app's to send and report.
  expect(onChangeModel).toHaveBeenCalledExactlyOnceWith("s-1", { model: "sonnet" });
  expect(onClose).toHaveBeenCalledOnce();
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("set_session_model");
});

it("clears a value to the agent's own default, and says an interrupted session takes it at its next resume", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "interrupted");
  const { onChangeModel } = await mount(session);

  expect(document.body.textContent).toContain("It is not running. These settings take effect the next time it resumes.");
  await act(async () => picker("Model").parentElement!.querySelector<HTMLElement>(partSelector.selectClearButton)!.click());
  await act(async () => confirm().click());

  expect(onChangeModel).toHaveBeenCalledExactlyOnceWith("s-1", { model: null });
});

it("names the version of the best available model an unset Model picker resolves to, and the efforts of that model", async () => {
  const session = sessionOf("s-1", parentConsole.id, undefined, "Fix search", "interrupted");
  await mount(session, "versioned");

  expect(picker("Model").textContent).toContain("Best available, Fable 5.1");
  await act(async () => picker("Reasoning effort").click());
  expect(optionElements().map((option) => option.textContent)).toEqual(["low", "max"]);
});

it("words the default model of a source this build does not know as the best available one", async () => {
  const session = sessionOf("s-1", parentConsole.id, undefined, "Fix search", "interrupted");
  await mount(session, "unknownSource");
  expect(picker("Model").textContent).toContain("Best available, Fable 5.1");
});

it("takes clearing the Model picker back to unset over a stored retired `best` for no change", async () => {
  const session = sessionOf("s-1", parentConsole.id, undefined, "Fix search", "interrupted", { model: "best" });
  const { onChangeModel } = await mount(session, "versioned");

  expect(picker("Model").textContent).toContain("Best available");
  await act(async () => picker("Model").click());
  await act(async () => optionElements().find((option) => option.textContent?.startsWith("Opus"))!.click());
  expect(confirm().disabled).toBe(false);
  await act(async () => picker("Model").parentElement!.querySelector<HTMLElement>(partSelector.selectClearButton)!.click());
  expect(confirm().disabled).toBe(true);
  expect(onChangeModel).not.toHaveBeenCalled();
});

it("does not offer Confirm while the session is starting", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "starting", { model: "sonnet" });
  const { onChangeModel } = await mount(session);

  await act(async () => picker("Model").parentElement!.querySelector<HTMLElement>(partSelector.selectClearButton)!.click());
  expect(confirm().disabled).toBe(true);
  await act(async () => confirm().click());
  expect(onChangeModel).not.toHaveBeenCalled();
});

it("marks a stored value the list lacks only once the list is known", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { model: "retired", effort: "ultra" });
  await mount(session, "pending");
  expect(picker("Model").textContent).toContain("retired");
  expect(picker("Model").textContent).not.toContain("Not in the list");
  expect(picker("Reasoning effort").textContent).not.toContain("Not in the list");
});

it("marks a stored value a loaded list lacks", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { model: "retired", effort: "ultra" });
  await mount(session);
  expect(picker("Model").textContent).toContain("Not in the list");
  expect(picker("Reasoning effort").textContent).toContain("Not in the list");
});

it("leaves a stored value unmarked when the list could not be read, the warning mark saying why", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { model: "retired", effort: "ultra" });
  await mount(session, "unavailable");
  expect(picker("Model").textContent).toContain("retired");
  expect(picker("Model").textContent).not.toContain("Not in the list");
  expect(picker("Reasoning effort").textContent).not.toContain("Not in the list");
});

it("marks nothing as missing from a list that came back empty", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { model: "retired", effort: "ultra" });
  await mount(session, "empty");
  expect(picker("Model").textContent).toContain("retired");
  expect(picker("Model").textContent).not.toContain("Not in the list");
  expect(picker("Reasoning effort").textContent).not.toContain("Not in the list");
});

const setSession = (store: ReturnType<typeof createStateStore>, session: Session, extra: Partial<Session>) =>
  act(async () => store.setState({ sessions: new Map([[session.id, { ...session, ...extra }]]) }));

it("follows a change made to the session while it is open, for the fields the user has not edited", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { effort: "low" });
  const { onChangeModel, store } = await mount(session);
  await act(async () => picker("Reasoning effort").click());
  await act(async () => optionElements().find((option) => option.textContent === "high")!.click());

  await setSession(store, session, { model: "sonnet", effort: "low" });
  expect(picker("Model").textContent).toContain("Sonnet");
  // The user's own edit stays.
  expect(picker("Reasoning effort").textContent).toContain("high");
  await act(async () => confirm().click());
  expect(onChangeModel).toHaveBeenCalledExactlyOnceWith("s-1", { effort: "high" });
});

it("recomputes what changed against the session's latest values", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { effort: "low" });
  const { store } = await mount(session);
  await act(async () => picker("Reasoning effort").click());
  await act(async () => optionElements().find((option) => option.textContent === "high")!.click());
  expect(confirm().disabled).toBe(false);

  // Another window made the same change: nothing is left to do.
  await setSession(store, session, { effort: "high" });
  expect(confirm().disabled).toBe(true);
});

it.each([
  ["starting", { status: "starting" }, "The session is starting…"],
  ["switching its account", { switching_account: true }, "The session is switching accounts…"],
] as const)("keeps Confirm disabled when the session becomes %s while the dialog is open", async (_name, change, explanation) => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { effort: "low" });
  const { onChangeModel, store } = await mount(session);
  await act(async () => picker("Reasoning effort").click());
  await act(async () => optionElements().find((option) => option.textContent === "high")!.click());
  expect(confirm().disabled).toBe(false);

  await setSession(store, session, change);
  expect(document.querySelector(partSelector.alert)?.textContent).toContain(explanation);
  expect(document.body.textContent).toContain("Wait for it to finish before changing the model settings.");
  expect(confirm().disabled).toBe(true);
  await act(async () => confirm().click());
  expect(onChangeModel).not.toHaveBeenCalled();
});

it("follows the session again for a field picked back to the session's value", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { effort: "low" });
  const { onChangeModel, store } = await mount(session);
  await act(async () => picker("Reasoning effort").click());
  await act(async () => optionElements().find((option) => option.textContent === "high")!.click());
  await act(async () => picker("Reasoning effort").click());
  await act(async () => optionElements().find((option) => option.textContent === "low")!.click());

  await setSession(store, session, { effort: "high" });
  expect(picker("Reasoning effort").textContent).toContain("high");
  expect(confirm().disabled).toBe(true);
  await act(async () => confirm().click());
  expect(onChangeModel).not.toHaveBeenCalled();
});

const failureModal = () => document.querySelector('[role="alertdialog"]');
const acknowledge = () => buttons().find((button) => button.textContent === "OK")!;

it("turns into a failure modal when the session is archived while the dialog is open", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { effort: "low" });
  const { onChangeModel, onClose, store } = await mount(session);
  await act(async () => picker("Reasoning effort").click());
  await act(async () => optionElements().find((option) => option.textContent === "high")!.click());

  await setSession(store, session, { status: "archived" });
  expect(failureModal()?.textContent).toContain("Cannot change the model");
  expect(failureModal()?.querySelectorAll("[data-inline-reference]")).toHaveLength(1);
  expect(failureModal()?.querySelector("[data-inline-reference]")?.textContent).toBe("Fix search");
  expect(failureModal()?.textContent).toContain("was archived, so its model cannot be changed. Reopen it to change its model and reasoning effort.");
  expect(buttons().some((button) => button.textContent === "Change model")).toBe(false);
  expect(onChangeModel).not.toHaveBeenCalled();
  await act(async () => acknowledge().click());
  expect(onClose).toHaveBeenCalledOnce();
});

it("turns into a failure modal when the session is deleted while the dialog is open, even if nothing was edited", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "idle", { has_conversation: false });
  const { onChangeModel, store } = await mount(session);
  expect(failureModal()).toBeNull();

  await act(async () => store.setState({ sessions: new Map() }));
  expect(failureModal()?.textContent).toContain("no longer exists, so its model cannot be changed.");
  expect(failureModal()?.querySelectorAll("[data-inline-reference]")).toHaveLength(1);
  expect(failureModal()?.querySelector("[data-inline-reference]")?.textContent).toBe("Fix search");
  expect(buttons().some((button) => button.textContent === "Change model")).toBe(false);
  expect(onChangeModel).not.toHaveBeenCalled();
});

it("says a running session with no conversation yet starts a fresh one", async () => {
  await mount(sessionOf("s-1", parentConsole.id, project.id, "Fix search", "idle", { has_conversation: false }));
  expect(document.body.textContent).toContain("It restarts with these settings and starts a new conversation because nothing has been typed into it yet.");
  expect(document.body.textContent).not.toContain("keeps its conversation");
});

it("says restarting a session waiting for the user ends the prompt it is showing", async () => {
  await mount(sessionOf("s-1", parentConsole.id, project.id, "Fix search", "waiting_user"));
  expect(document.body.textContent).toContain("It is waiting for you, and restarting ends the prompt it is showing.");
});

it("says restarting a dormant session closes the view of its background agents it is showing", async () => {
  await mount(sessionOf("s-1", parentConsole.id, project.id, "Fix search", "dormant"));
  expect(document.body.textContent).toContain("It is showing its background agents, and restarting closes that view.");
});

it("does not mention a prompt for a session that is not waiting for the user", async () => {
  await mount(sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working"));
  expect(document.body.textContent).not.toContain("It is waiting for you, and restarting ends the prompt it is showing.");
});

it("freezes the latest session name when a renamed session is deleted", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "idle");
  const { store } = await mount(session);
  await setSession(store, session, { title: "New title" });
  expect(document.querySelector('[role="dialog"] [data-inline-reference]')?.textContent).toBe("New title");
  await act(async () => store.setState({ sessions: new Map() }));
  expect(failureModal()?.querySelector("[data-inline-reference]")?.textContent).toBe("New title");
  expect(failureModal()?.textContent).not.toContain("Fix search");
});

const pickOption = async (name: string, option: (text: string) => boolean) => {
  await act(async () => picker(name).click());
  await act(async () => optionElements().find((entry) => option(entry.textContent ?? ""))!.click());
};

it("starts on the model the session is running when it differs from the project's, so the project's can be chosen", async () => {
  // The project launches Opus; the agent's records show the session running Fable.
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { observed_model: "claude-fable-5-1" });
  const { onChangeModel } = await mount(session, "versioned");

  expect(picker("Model").textContent).toContain("Fable");
  expect(confirm().disabled).toBe(true);

  await pickOption("Model", (text) => text.startsWith("Opus"));
  expect(confirm().disabled).toBe(false);
  await act(async () => confirm().click());

  expect(onChangeModel).toHaveBeenCalledExactlyOnceWith("s-1", { model: "opus", reapply: true });
});

it("applies picking the session's own model again when the records show it running another", async () => {
  // The session is launched with Fable, not the project's Opus, and the agent was switched to Opus from inside.
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { model: "fable", observed_model: "claude-opus-5-5" });
  const { onChangeModel } = await mount(session, "versioned");

  expect(picker("Model").textContent).toContain("Opus");
  expect(confirm().disabled).toBe(true);

  await pickOption("Model", (text) => text.startsWith("Fable"));
  expect(confirm().disabled).toBe(false);
  await act(async () => confirm().click());

  expect(onChangeModel).toHaveBeenCalledExactlyOnceWith("s-1", { model: "fable", reapply: true });
});

it("takes picking back the model shown from the records for no edit", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { observed_model: "claude-fable-5-1" });
  const { onChangeModel } = await mount(session, "versioned");

  await pickOption("Model", (text) => text.startsWith("Opus"));
  expect(confirm().disabled).toBe(false);
  await pickOption("Model", (text) => text.startsWith("Fable"));
  expect(confirm().disabled).toBe(true);
  expect(onChangeModel).not.toHaveBeenCalled();
});

it("sends the untouched effort shown from the records along with a changed model", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { effort: "high", observed_effort: "low" });
  const { onChangeModel } = await mount(session);

  expect(picker("Reasoning effort").textContent).toContain("low");
  expect(confirm().disabled).toBe(true);

  await pickOption("Model", (text) => text === "Sonnet");
  await act(async () => confirm().click());

  expect(onChangeModel).toHaveBeenCalledExactlyOnceWith("s-1", { model: "sonnet", effort: "low", reapply: true });
});

it("sends the untouched model shown from the records along with a changed effort", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { observed_model: "claude-fable-5-1" });
  const { onChangeModel } = await mount(session, "versioned");

  await pickOption("Reasoning effort", (text) => text === "max");
  await act(async () => confirm().click());

  expect(onChangeModel).toHaveBeenCalledExactlyOnceWith("s-1", { model: "fable", effort: "max", reapply: true });
});

it("takes a session running what it is launched with as it did before the records were read", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { observed_model: "claude-opus-5-5", observed_effort: "high" });
  const { onChangeModel } = await mount(session, "versioned");

  expect(picker("Model").textContent).toContain("Opus");
  expect(confirm().disabled).toBe(true);

  await pickOption("Reasoning effort", (text) => text === "low");
  await act(async () => confirm().click());

  expect(onChangeModel).toHaveBeenCalledExactlyOnceWith("s-1", { effort: "low" });
});

it("shows the launch model until the model list is known", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { observed_model: "claude-fable-5-1" });
  await mount(session, "pending");

  expect(picker("Model").textContent).toContain("opus");
  expect(picker("Model").textContent).not.toContain("Fable");
});

it("leaves the launch model in place when the observed model is not in the list", async () => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { observed_model: "claude-sonnet-9-9" });
  await mount(session, "versioned");

  expect(picker("Model").textContent).toContain("Opus");
  expect(confirm().disabled).toBe(true);
});

it.each(["pending", "unavailable"] as const)("shows the launch effort while the model list is %s, though the records show another", async (models) => {
  const session = sessionOf("s-1", parentConsole.id, project.id, "Fix search", "working", { effort: "high", observed_effort: "low" });
  await mount(session, models);

  expect(picker("Reasoning effort").textContent).toContain("high");
  expect(picker("Reasoning effort").textContent).not.toContain("low");
  expect(confirm().disabled).toBe(true);
});
