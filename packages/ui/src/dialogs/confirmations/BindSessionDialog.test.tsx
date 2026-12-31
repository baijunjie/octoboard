// @vitest-environment jsdom
import { format } from "../../i18n/catalog";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { errorAlerts } from "../../components/alerts/errorAlerts";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../../components/announce/StatusAnnouncer";
import { withModality } from "../../components/dialog/dialogTestSupport";
import { accountOf, sessionOf, snapshotState } from "../../fixtures/builders";
import type { Session, Settings } from "../../protocol";
import type { RequestHandler } from "../../requests";
import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import { acknowledgeAllAlerts } from "../../test/alertQueue";
import { fakeTimers, runOutTimers } from "../../test/clock";
import { daemonError } from "../../test/daemonError";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { BindSessionDialog } from "./BindSessionDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(acknowledgeAllAlerts);

const session = sessionOf("source", "workspace", "project", "Review sidebar", "idle");
const hub = sessionOf("hub", "workspace", undefined, "Plan rollout", "idle", { started_at: 1000 });
const coordinator = sessionOf("coordinator", "workspace", "project", "Lead navigation", "working");
const candidates = [hub, coordinator];

function mount(owners: Session[] = candidates, answer: RequestHandler = async () => ({ type: "ack", id: null }), settings?: Settings) {
  withModality("pointer");
  fakeTimers();
  const onClose = vi.fn();
  const request = vi.fn(answer);
  const daemon = testDaemon({ request, state: snapshotState({ sessions: [session, ...owners], settings }) });
  mountHost(<BindSessionDialog requested={session} onClose={onClose} />, { daemon });
  return { daemon, onClose, request };
}

const picker = () => document.querySelector('[role="dialog"]')!;
const confirmation = () => document.querySelector('[role="alertdialog"]');
const headings = () => [...picker().querySelectorAll("h3")].map((heading) => heading.textContent);
const ownerButtons = () => [...picker().querySelectorAll<HTMLButtonElement>("h3 ~ button")];
const searchField = () => picker().querySelector<HTMLInputElement>('input[aria-label="Search sessions"]')!;
const status = () => picker().querySelector<HTMLElement>('[role="status"]')!;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function choose(name: string) {
  const button = ownerButtons().find((row) => row.textContent?.includes(name));
  expect(button).toBeDefined();
  return act(async () => button!.click());
}

function search(text: string) {
  const field = searchField();
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

it("groups eligible running owners, newest first, and names each by title and agent with account", () => {
  const secondHub = sessionOf("second", "workspace", undefined, "Review launch", "idle", {
    started_at: 2000, account_id: "work", config_dir: "/home/work",
  });
  const settings = { ...DEFAULT_SETTINGS, accounts: [accountOf("work", "claude", "Work account", "/home/work")] };
  mount([
    hub, coordinator, secondHub,
    sessionOf("archived", "workspace", undefined, "Archived", "archived"),
    sessionOf("starting", "workspace", "project", "Still starting", "starting"),
    sessionOf("interrupted", "workspace", "project", "Interrupted", "interrupted"),
    sessionOf("outside-workspace", "elsewhere", undefined, "Other workspace", "idle"),
    sessionOf("outside-project", "workspace", "other-project", "Other project", "working"),
    sessionOf("worker", "workspace", "project", "Worker", "idle", { bound_to: coordinator.id }),
  ], undefined, settings);

  expect(headings()).toEqual(["Hub sessions", "Project sessions"]);
  const labels = ownerButtons().map((button) => button.getAttribute("aria-label"));
  expect(labels).toEqual([
    expect.stringMatching(/Review launch.*Claude.*Work account/),
    expect.stringMatching(/Plan rollout.*Claude/),
    expect.stringMatching(/Lead navigation.*Claude/),
  ]);
});

it("omits project candidates when the session already owns another one, even an archived one", () => {
  const archivedChild = sessionOf("child", "workspace", "project", "Archived child", "archived", { bound_to: session.id });
  mount([hub, coordinator, archivedChild]);
  expect(headings()).toEqual(["Hub sessions"]);
  expect(ownerButtons().map((button) => button.textContent)).toEqual([expect.stringContaining("Plan rollout")]);
});

it("searches by title or agent, with a distinct empty result for an unmatched query", async () => {
  const codex = { ...coordinator, agent: "codex" as const };
  const { request } = mount([hub, codex]);
  const announcement = status();
  expect(announcement.textContent).toBe("");
  await advance(AFTER_FOCUS_MOVE_DELAY_MS);

  await search("  NAVIGATION  ");
  expect(headings()).toEqual(["Project sessions"]);
  expect(ownerButtons().map((button) => button.textContent)).toEqual([expect.stringContaining("Lead navigation")]);

  await search("Claude");
  expect(headings()).toEqual(["Hub sessions"]);
  expect(ownerButtons().map((button) => button.textContent)).toEqual([expect.stringContaining("Plan rollout")]);

  await search("No such session");
  expect(headings()).toEqual([]);
  expect(status()).toBe(announcement);
  expect(announcement.textContent).toBe(format("en", "composer.mention.none"));
  expect([...picker().querySelectorAll('[aria-hidden="true"]')].some((element) =>
    element.textContent === "No matching sessions")).toBe(true);

  await search("Claude");
  expect(status()).toBe(announcement);
  expect(announcement.textContent).toBe("");
  expect(picker().textContent).not.toContain(format("en", "composer.mention.none"));
  expect(request).not.toHaveBeenCalled();
});

it("shows the empty picker immediately and announces it after the opening focus move", async () => {
  mount([]);
  expect(headings()).toEqual([]);
  const announcement = status();
  expect(picker().textContent).toContain("No possible owners");
  expect(announcement.textContent).toBe("");
  await advance(AFTER_FOCUS_MOVE_DELAY_MS - 1);
  expect(announcement.textContent).toBe("");

  await advance(1);
  expect(status()).toBe(announcement);
  expect(announcement.textContent).toBe("No possible owners");
});

it.each([
  ["the focused row", coordinator, true],
  ["another row", hub, false],
] as const)("keeps keyboard focus in the picker when %s becomes ineligible", async (_row, stopped, focusSearch) => {
  const { daemon } = mount();
  runOutTimers();
  const focused = ownerButtons().find((row) => row.textContent?.includes(coordinator.title))!;
  act(() => focused.focus());
  expect(document.activeElement).toBe(focused);

  const sessions = new Map(daemon.store.getState().sessions);
  sessions.set(stopped.id, { ...stopped, status: "interrupted" });
  await act(async () => daemon.store.setState({ sessions }));
  runOutTimers();

  expect(ownerButtons()).toHaveLength(1);
  expect(document.activeElement).toBe(focusSearch ? searchField() : focused);
});

it("asks before binding, names both sessions and keeps the user's search after cancelling", async () => {
  const { onClose, request } = mount();
  await search("navigation");
  await choose("Lead navigation");

  const question = confirmation()!;
  expect(question.textContent).toContain(session.title);
  expect(question.textContent).toContain(coordinator.title);
  expect(question.textContent).toContain(format("en", "dialog.bindSession.project"));
  expect(request).not.toHaveBeenCalled();

  await act(async () => [...question.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!.click());
  expect(confirmation()).toBeNull();
  expect(picker().querySelector("input")?.value).toBe("navigation");
  expect(ownerButtons()).toHaveLength(1);
  expect(request).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("submits the chosen session and owner once after confirmation and closes on success", async () => {
  const { onClose, request } = mount();
  await choose("Plan rollout");
  const question = confirmation()!;
  expect(question.textContent).toContain(format("en", "dialog.bindSession.hub"));
  expect(request).not.toHaveBeenCalled();

  const form = question.querySelector("form")!;
  await act(async () => {
    form.requestSubmit();
    form.requestSubmit();
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "bind_session", session: session.id, owner: hub.id });
  expect(onClose).toHaveBeenCalledOnce();
});

it.each([
  ["acknowledged", true],
  ["refused because another owner was bound first", false],
] as const)("closes once when a binding update arrives before the request is %s", async (_outcome, succeeds) => {
  let finish!: () => void;
  const reply = new Promise<{ type: "ack"; id: null }>((resolve, reject) => {
    finish = () => {
      if (succeeds) resolve({ type: "ack", id: null });
      else reject(daemonError("session_already_bound", { session: session.id }));
    };
  });
  const { daemon, onClose, request } = mount(candidates, () => reply);
  await choose("Lead navigation");
  await act(async () => confirmation()!.querySelector("form")!.requestSubmit());

  const sessions = new Map(daemon.store.getState().sessions);
  sessions.set(session.id, {
    ...session,
    bound_to: succeeds ? coordinator.id : hub.id,
    role: succeeds ? "worker" : "coordinator",
  });
  await act(async () => daemon.store.setState({ sessions }));
  expect(confirmation()).toBeNull();
  expect(picker()).toBeNull();

  await act(async () => finish());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "bind_session", session: session.id, owner: coordinator.id });
  expect(onClose).toHaveBeenCalledOnce();
  expect(errorAlerts.getSnapshot()).toHaveLength(succeeds ? 0 : 1);
});

it("takes a candidate that stopped running out of the picker and cancels its confirmation", async () => {
  const { daemon, request, onClose } = mount();
  await choose("Lead navigation");
  expect(confirmation()).not.toBeNull();

  const sessions = new Map(daemon.store.getState().sessions);
  sessions.set(coordinator.id, { ...coordinator, status: "interrupted" });
  await act(async () => daemon.store.setState({ sessions }));

  expect(confirmation()).toBeNull();
  expect(ownerButtons().map((button) => button.textContent)).toEqual([expect.stringContaining("Plan rollout")]);
  expect(request).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("keeps the confirmation while a chosen owner becomes ineligible during submission", async () => {
  const refusal = daemonError("owner_cannot_own", { session: session.id, owner: coordinator.id });
  let refuse!: () => void;
  const reply = new Promise<never>((_resolve, reject) => { refuse = () => reject(refusal); });
  const { daemon, onClose, request } = mount(candidates, () => reply);
  await choose("Lead navigation");
  const question = confirmation()!;
  await act(async () => question.querySelector("form")!.requestSubmit());

  const sessions = new Map(daemon.store.getState().sessions);
  sessions.set(coordinator.id, { ...coordinator, status: "interrupted" });
  await act(async () => daemon.store.setState({ sessions }));

  expect(confirmation()).toBe(question);
  expect(question.textContent).toContain(coordinator.title);
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "bind_session", session: session.id, owner: coordinator.id });
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => refuse());

  expect(confirmation()).toBeNull();
  expect(ownerButtons().map((button) => button.textContent)).toEqual([expect.stringContaining(hub.title)]);
  expect(errorAlerts.getSnapshot()).toEqual([expect.objectContaining({
    title: format("en", "sidebar.session.bindFailedTitle"), session: session.id, error: refusal,
  })]);
  expect(onClose).not.toHaveBeenCalled();
});

it("reports the daemon's refusal once even when the confirmation is submitted twice", async () => {
  const { onClose, request } = mount(candidates, async () => {
    throw daemonError("session_already_bound", { session: session.id });
  });
  await choose("Lead navigation");
  const form = confirmation()!.querySelector("form")!;
  await act(async () => {
    form.requestSubmit();
    form.requestSubmit();
  });

  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "bind_session", session: session.id, owner: coordinator.id });
  expect(errorAlerts.getSnapshot()).toEqual([expect.objectContaining({
    title: format("en", "sidebar.session.bindFailedTitle"),
    session: session.id,
    error: expect.objectContaining({ code: "session_already_bound", message: format("en", "daemon.session_already_bound") }),
  })]);
  expect(onClose).not.toHaveBeenCalled();
});
