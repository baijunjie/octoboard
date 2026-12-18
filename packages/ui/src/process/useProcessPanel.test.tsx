// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { CodedError } from "../errors/codedError";
import { consoleOf, projectOf, sessionOf } from "../fixtures/builders";
import type { AsideOwner } from "../layout/asideOwner";
import type { Event, ProcessTree, ClientRequestBody } from "../protocol";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import { POLL_MS, type ProcessPolling } from "./processPolling";
import { useProcessPanel } from "./useProcessPanel";
import { fakeTimers } from "../test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const console_ = consoleOf("c", "Main");
const project = projectOf("p", console_.id, "App");
const first = sessionOf("a", console_.id, project.id, "First", "idle");
const second = sessionOf("b", console_.id, project.id, "Second", "idle");
const tree = (id: string, session_id?: string): ProcessTree => ({ id, session_id, command: "dev", cwd: "/app", cwd_missing: false, kept: false, keepable: true, started_at: 0, process_count: 1, memory_bytes: 0, ports: [] });

async function mount(handler: (body: ClientRequestBody) => Promise<Event>, initialSelection?: string) {
  fakeTimers();
  const request = vi.fn(handler);
  const daemon = testDaemon({
    state: { projects: new Map([[project.id, project]]), sessions: new Map([[first.id, first], [second.id, second]]) },
    request, showNotice: vi.fn(),
  });
  let owner: AsideOwner = { kind: "project", project: project.id };
  let selected: string | undefined = initialSelection;
  let polling: ProcessPolling = "live";
  let data!: ReturnType<typeof useProcessPanel>;
  let renders = 0;
  function Probe() { renders++; data = useProcessPanel(owner, selected, polling); return null; }
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  const render = async () => act(async () => root.render(<TestHost daemon={daemon}><Probe /></TestHost>));
  await render();
  onTestFinished(() => { act(() => root.unmount()); element.remove(); });
  return {
    daemon,
    request,
    data: () => data,
    renders: () => renders,
    select: async (id: string | undefined) => { selected = id; await render(); },
    owner: async (next: AsideOwner) => { owner = next; await render(); },
    polling: async (next: ProcessPolling) => { polling = next; await render(); },
  };
}

it("defaults to all project trees, follows sidebar changes, and preserves a manual filter until the next change", async () => {
  const panel = await mount(async () => ({ type: "processes_listed", id: null, trees: [tree("1", first.id), tree("2", second.id), tree("3")] }));
  expect(panel.data().trees).toHaveLength(3);
  await panel.select(first.id);
  expect(panel.data().trees?.map((item) => item.id)).toEqual(["1"]);
  await act(async () => panel.data().selectSession(second.id));
  expect(panel.data().trees?.map((item) => item.id)).toEqual(["2"]);
  await panel.select(first.id);
  expect(panel.data().sessionId).toBe(second.id);
  await panel.select(second.id);
  await act(async () => panel.data().selectSession(undefined));
  expect(panel.data().trees).toHaveLength(3);
  await panel.select(first.id);
  expect(panel.data().sessionId).toBe(first.id);
  expect(panel.request.mock.calls).toHaveLength(1);
});

it("does not render again for an unchanged refresh failure, but shows changed diagnostics and clears a recovered warning", async () => {
  let failure: { message: string; code: string; params: Record<string, string>; stack: string } | undefined;
  const panel = await mount(async () => {
    if (failure) {
      const error = new CodedError(failure.message, failure.code, { ...failure.params });
      error.stack = failure.stack;
      throw error;
    }
    return { type: "processes_listed", id: null, trees: [tree("1", first.id)] };
  });
  const poll = () => act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  failure = { message: "unavailable", code: "unexpected_error", params: { detail: "offline" }, stack: "trace-a" };
  await poll();
  const renders = panel.renders();
  const error = panel.data().error;
  await poll();
  await poll();
  expect(panel.renders()).toBe(renders);
  expect(panel.data().error).toBe(error);
  for (const change of [
    { message: "disconnected" },
    { params: { detail: "timeout" } },
    { stack: "trace-b" },
    { code: "other_failure" },
  ]) {
    failure = { ...failure, ...change };
    const before = panel.renders();
    await poll();
    expect(panel.renders()).toBeGreaterThan(before);
    expect(panel.data().error).toMatchObject(failure);
  }
  failure = undefined;
  await poll();
  expect(panel.data().error).toBeUndefined();
  expect(panel.data().trees).toHaveLength(1);
  const recovered = panel.renders();
  await poll();
  expect(panel.renders()).toBe(recovered);
});

it("falls back to all when a manually selected session is deleted", async () => {
  const panel = await mount(async () => ({ type: "processes_listed", id: null, trees: [tree("1", first.id), tree("2")] }));
  await act(async () => panel.data().selectSession(first.id));
  await act(async () => panel.daemon.store.setState({ sessions: new Map([[second.id, second]]) }));
  expect(panel.data().sessionId).toBeUndefined();
  expect(panel.data().trees).toHaveLength(2);
});

it("stops polling when inactive, resumes when active, and ignores late answers from the previous owner", async () => {
  let finish!: (answer: Event) => void;
  const panel = await mount(async (body) => body.type === "list_processes" && "project_id" in body
    ? new Promise<Event>((resolve) => { finish = resolve; })
    : { type: "processes_listed", id: null, trees: [tree("console", "console")] });
  expect(panel.data().trees).toBeUndefined();
  await panel.owner({ kind: "report", consoleSession: "console" });
  expect(panel.data().trees?.map((item) => item.id)).toEqual(["console"]);
  await act(async () => finish({ type: "processes_listed", id: null, trees: [tree("stale", first.id)] }));
  expect(panel.data().trees?.map((item) => item.id)).toEqual(["console"]);
  await panel.polling("off");
  const calls = panel.request.mock.calls.length;
  await act(async () => void vi.advanceTimersByTime(3 * POLL_MS.live));
  expect(panel.request.mock.calls).toHaveLength(calls);
  await panel.polling("live");
  expect(panel.request.mock.calls).toHaveLength(calls + 1);
});

it("initializes the filter from an already selected session", async () => {
  const panel = await mount(async () => ({ type: "processes_listed", id: null, trees: [tree("1", first.id), tree("2", second.id)] }), first.id);
  expect(panel.data().sessionId).toBe(first.id);
  expect(panel.data().trees?.map((item) => item.id)).toEqual(["1"]);
});

it("lists every session of a project it is told to show all of, though the selected session belongs to it", async () => {
  const panel = await mount(async () => ({ type: "processes_listed", id: null, trees: [tree("1", first.id), tree("2", second.id)] }), first.id);
  expect(panel.data().sessionId).toBe(first.id);
  await act(async () => panel.data().showAllOf(project.id));
  expect(panel.data().sessionId).toBeUndefined();
  expect(panel.data().trees?.map((item) => item.id)).toEqual(["1", "2"]);
  await panel.select(second.id);
  expect(panel.data().sessionId).toBe(second.id);
});

it("polls every 15 seconds in the background and every 3 while live", async () => {
  const panel = await mount(async () => ({ type: "processes_listed", id: null, trees: [] }));
  await panel.polling("background");
  const calls = () => panel.request.mock.calls.length;
  const before = calls();
  await act(async () => void vi.advanceTimersByTime(POLL_MS.background - 1));
  expect(calls()).toBe(before);
  await act(async () => void vi.advanceTimersByTime(1));
  expect(calls()).toBe(before + 1);
  await panel.polling("live");
  const live = calls();
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  expect(calls()).toBe(live + 1);
});

it("pauses while the document is hidden and asks at once when it is shown again", async () => {
  const panel = await mount(async () => ({ type: "processes_listed", id: null, trees: [] }));
  const calls = () => panel.request.mock.calls.length;
  let hidden = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  onTestFinished(() => void vi.restoreAllMocks());
  const before = calls();
  await act(async () => void vi.advanceTimersByTime(3 * POLL_MS.live));
  expect(calls()).toBe(before);
  hidden = false;
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  expect(calls()).toBe(before + 1);
});

it("asks for no processes while the console owns the aside, which has no Processes panel, and polls for none", async () => {
  const panel = await mount(async () => ({ type: "processes_listed", id: null, trees: [tree("1")] }));
  await panel.owner({ kind: "console", console: console_.id });
  panel.request.mockClear();
  await act(async () => void vi.advanceTimersByTime(3 * POLL_MS.live));
  expect(panel.request).not.toHaveBeenCalled();
  expect(panel.data().projectId).toBeUndefined();
  expect(panel.data().sessionId).toBeUndefined();
  expect(panel.data().trees).toBeUndefined();
});

it("exposes the followed session through the user's own changes of the filter", async () => {
  const panel = await mount(async () => ({ type: "processes_listed", id: null, trees: [] }));
  expect(panel.data().followedSessionId).toBeUndefined();
  await panel.select(first.id);
  expect(panel.data().followedSessionId).toBe(first.id);
  await act(async () => panel.data().selectSession(second.id));
  expect(panel.data().followedSessionId).toBe(first.id);
  await act(async () => panel.data().selectSession(undefined));
  expect(panel.data().followedSessionId).toBe(first.id);
  await panel.select(second.id);
  expect(panel.data().followedSessionId).toBe(second.id);
});
