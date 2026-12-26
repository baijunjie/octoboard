// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { fakeTimers } from "../test/clock";
import { PANE_EDGE_DWELL_MS } from "./paneOverlay";
import { WORKSPACE_PEEK_DWELL_MS, type WorkspacePeek, useWorkspacePeek } from "./useWorkspacePeek";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

beforeEach(() => {
  fakeTimers();
  // Registered first, so it runs after the unmounts that `mount` registers.
  onTestFinished(() => {
    root = undefined;
  });
});

/** Mounts the hook over a stand-in for the sidebar's peek state; `reveal` makes it active, as the
 * real one does. */
function mount(peekable = true) {
  const control = { peekable, active: false, reveal: vi.fn(), keep: vi.fn(), leave: vi.fn() };
  let latest!: WorkspacePeek;
  function Probe() {
    latest = useWorkspacePeek(control);
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const mounted = (root = createRoot(container));
  onTestFinished(() => {
    act(() => mounted.unmount());
    container.remove();
  });
  const render = () => act(() => mounted.render(<Probe />));
  render();
  return { control, render, peek: () => latest };
}
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

it("floats the sidebar in, showing the workspace, only after the pointer has rested for the dwell", () => {
  const { control, peek } = mount();
  act(() => peek().hoverWorkspace("c-1"));
  wait(WORKSPACE_PEEK_DWELL_MS - 1);
  expect(control.reveal).not.toHaveBeenCalled();
  expect(peek().workspaceId).toBeUndefined();
  wait(1);
  expect(control.reveal).toHaveBeenCalledTimes(1);
  expect(peek().workspaceId).toBe("c-1");
});

it("does not float the sidebar in when the pointer leaves the avatar before the dwell is over", () => {
  const { control, peek } = mount();
  act(() => peek().hoverWorkspace("c-1"));
  wait(WORKSPACE_PEEK_DWELL_MS - 1);
  act(() => peek().leaveWorkspace());
  wait(WORKSPACE_PEEK_DWELL_MS);
  expect(control.reveal).not.toHaveBeenCalled();
  expect(control.leave).toHaveBeenCalledTimes(1);
});

it("switches the shown workspace at once, with no dwell, while the sidebar is out", () => {
  const { control, render, peek } = mount();
  act(() => peek().hoverWorkspace("c-1"));
  wait(WORKSPACE_PEEK_DWELL_MS);
  control.active = true;
  render();
  act(() => peek().leaveWorkspace());
  act(() => peek().hoverWorkspace("c-2"));
  expect(peek().workspaceId).toBe("c-2");
  expect(control.keep).toHaveBeenCalledTimes(1);
  expect(control.reveal).toHaveBeenCalledTimes(1);
});

it("keeps showing the workspace after the sidebar slid away, and drops it once the sidebar cannot float", () => {
  const { control, render, peek } = mount();
  act(() => peek().hoverWorkspace("c-1"));
  wait(WORKSPACE_PEEK_DWELL_MS);
  control.active = true;
  render();
  control.active = false;
  render();
  expect(peek().workspaceId).toBe("c-1");
  control.peekable = false;
  render();
  expect(peek().workspaceId).toBeUndefined();
});

it("does nothing where the sidebar cannot float: docked, or mobile", () => {
  const { control, peek } = mount(false);
  act(() => peek().hoverWorkspace("c-1"));
  wait(WORKSPACE_PEEK_DWELL_MS * 2);
  expect(control.reveal).not.toHaveBeenCalled();
  expect(peek().workspaceId).toBeUndefined();
});

it("shows only the last of two avatars the pointer crossed within the dwell, revealing once", () => {
  const { control, peek } = mount();
  act(() => peek().hoverWorkspace("c-1"));
  wait(WORKSPACE_PEEK_DWELL_MS / 2);
  act(() => peek().leaveWorkspace());
  act(() => peek().hoverWorkspace("c-2"));
  wait(WORKSPACE_PEEK_DWELL_MS);
  expect(control.reveal).toHaveBeenCalledTimes(1);
  expect(peek().workspaceId).toBe("c-2");
});

it("does not float the sidebar in when it unmounts during the dwell", () => {
  const { control, peek } = mount();
  act(() => peek().hoverWorkspace("c-1"));
  act(() => root!.unmount());
  wait(WORKSPACE_PEEK_DWELL_MS * 2);
  expect(control.reveal).not.toHaveBeenCalled();
});

it("floats the sidebar in at once from the toggle, showing the current workspace rather than a previewed one", () => {
  const { control, peek } = mount();
  act(() => peek().hoverWorkspace("c-1"));
  wait(WORKSPACE_PEEK_DWELL_MS);
  expect(peek().workspaceId).toBe("c-1");
  act(() => peek().reveal());
  expect(control.reveal).toHaveBeenCalledTimes(2);
  expect(peek().workspaceId).toBeUndefined();
});

it("does not float the sidebar in from the toggle where it cannot float", () => {
  const { control, peek } = mount(false);
  act(() => peek().reveal());
  expect(control.reveal).not.toHaveBeenCalled();
});

it("cancels a pending dwell when the toggle floats the sidebar in", () => {
  const { control, peek } = mount();
  act(() => peek().hoverWorkspace("c-1"));
  act(() => peek().reveal());
  wait(WORKSPACE_PEEK_DWELL_MS * 2);
  expect(control.reveal).toHaveBeenCalledTimes(1);
  expect(peek().workspaceId).toBeUndefined();
});

it("reveals the current workspace after resting on blank rail space, without resetting on each move", () => {
  const { control, peek } = mount();
  act(() => peek().hoverRail());
  wait(PANE_EDGE_DWELL_MS / 2);
  act(() => peek().hoverRail());
  wait(PANE_EDGE_DWELL_MS / 2 - 1);
  expect(control.reveal).not.toHaveBeenCalled();
  wait(1);
  expect(control.reveal).toHaveBeenCalledOnce();
  expect(peek().workspaceId).toBeUndefined();
});

it("cancels blank-rail dwell on a control or when floating becomes unavailable", () => {
  const { control, peek, render } = mount();
  act(() => peek().hoverRail());
  wait(PANE_EDGE_DWELL_MS - 1);
  act(() => peek().leaveRail());
  wait(PANE_EDGE_DWELL_MS);
  expect(control.reveal).not.toHaveBeenCalled();
  act(() => peek().hoverRail());
  control.peekable = false;
  render();
  wait(PANE_EDGE_DWELL_MS);
  expect(control.reveal).not.toHaveBeenCalled();
});

it("lets an avatar keep its own preview after leaving blank rail space", () => {
  const { control, peek } = mount();
  act(() => peek().hoverRail());
  wait(PANE_EDGE_DWELL_MS - 1);
  act(() => peek().hoverWorkspace("c-2"));
  wait(WORKSPACE_PEEK_DWELL_MS);
  expect(control.reveal).toHaveBeenCalledOnce();
  expect(peek().workspaceId).toBe("c-2");
});

it("clears a pending blank-rail reveal on unmount", () => {
  const { control, peek } = mount();
  act(() => peek().hoverRail());
  act(() => root!.unmount());
  expect(vi.getTimerCount()).toBe(0);
  wait(PANE_EDGE_DWELL_MS);
  expect(control.reveal).not.toHaveBeenCalled();
});
