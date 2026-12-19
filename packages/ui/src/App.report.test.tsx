// @vitest-environment jsdom
import { act } from "react";
import { setInteractionModality } from "react-aria";
import { getInteractionModality } from "react-aria/private/interactions/useFocusVisible";
import { expect, it, onTestFinished, vi } from "vitest";

import { App } from "./App";
import { stubWindow } from "./appTestSupport";
import { PanelHeader } from "./components/panel/PanelHeader";
import { mountForTooltip } from "./components/hint/tooltipTestSupport";
import { visibility } from "./layout/panelVisibility";
import { PANE_INSET_MS } from "./layout/paneDockMotion";
import { consoleOf, markdownContent, pageOf, projectOf, sessionOf, snapshotState } from "./fixtures/builders";
import { PlatformProvider } from "./platform/react";
import { partSelector } from "./primitives";
import type { ClientRequestBody, Event, Project } from "./protocol";
import { applyDaemonEvent, DaemonProvider, type Daemon } from "./store";
import { defaultDaemonReply, testDaemon } from "./test/testDaemon";
import { ThemeProvider } from "./preferences/theme";
import { BROWSER_HOST } from "./test/hosts";
import { fakeTimers } from "./test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("./project-browser/LazyProjectBrowser", () => ({
  LazyProjectBrowser: ({ project }: { project: Project }) => <PanelHeader title={project.name} />,
}));
vi.mock("./terminal/shell/ShellTerminalPanel", () => ({ ShellTerminalPanel: () => <PanelHeader title="Terminal" /> }));
vi.mock("./terminal/shell/shellTerminals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./terminal/shell/shellTerminals")>();
  return { ...actual, startShellTerminal: vi.fn(async () => undefined) };
});
// The real panel, with markers saying whose pages it is given, which is what a project session's Report panel is about.
vi.mock("./report/ReportPanel", async (importOriginal) => {
  const { ReportPanel } = await importOriginal<typeof import("./report/ReportPanel")>();
  return {
    ReportPanel: ({ sessionId }: { sessionId: string }) => (
      <>
        <ReportPanel sessionId={sessionId} />
        <span data-report-session={sessionId} />
        <button type="button" data-in-report>inside</button>
      </>
    ),
  };
});
vi.mock("./terminal/TerminalController", () => ({
  TerminalController: class {
    constructor() {
      return new Proxy(this, { get: (target, key) => (key === "then" ? undefined : key in target ? Reflect.get(target, key) : () => {}) });
    }
  },
}));

function mountApp(narrow = false) {
  stubWindow(narrow ? 390 : 1400);
  const console_ = consoleOf("c-rep", "Main");
  const project = projectOf("p-site", console_.id, "Website");
  const sessions = [
    sessionOf("s-one", console_.id, project.id, "First work", "idle"),
    sessionOf("s-two", console_.id, project.id, "Second work", "idle"),
    sessionOf("s-none", console_.id, project.id, "No pages", "idle"),
  ];
  const request = vi.fn(async (body: ClientRequestBody) => defaultDaemonReply(body)) as Daemon["request"] & ReturnType<typeof vi.fn>;
  const daemon = testDaemon({
    state: snapshotState({ consoles: [console_], projects: [project], sessions }),
    request,
    showNotice: vi.fn(),
  });
  mountForTooltip(
    <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
      <ThemeProvider><DaemonProvider value={daemon}><App /></DaemonProvider></ThemeProvider>
    </PlatformProvider>,
  );
  /** What the daemon broadcasts, as the window receives it. */
  const receive = (event: Event) => act(() => applyDaemonEvent(daemon.store, event));
  /** The daemon's `snapshot` of what the window already holds: it carries no pages. */
  const resnapshot = () => {
    const state = daemon.store.getState();
    return receive({
      type: "snapshot",
      hosts: [...(state.hosts?.values() ?? [])], consoles: [...state.consoles.values()], projects: [...state.projects.values()],
      sessions: [...state.sessions.values()], trusted_directories: [], settings: state.settings, git_statuses: [], providers: state.providers,
      agent_availability: [], account_quotas: [], account_logins: [], account_sharing: [], agent_cli_statuses: [], daemon_update: null, home_dir: null, host: { os: "macos", path_style: "unix", file_links: true, trash: "trash", settings: "system_settings", keep_awake: false, application: true, export_projects: true }, keep_awake_held: false, shell_terminals: [], remote_access: null, attachments: { max_bytes: 104857600, max_part_bytes: 1048576 },
    });
  };
  // Each page is newer than the one before, as the daemon stamps them, so the newest is the last pushed.
  let pushed = 0;
  const push = (session: string, id: string) => receive({ type: "page_created", page: pageOf(id, session, markdownContent(id), -pushed++) });
  return { request, receive, push, resnapshot };
}

const pressElement = (element: HTMLElement | null | undefined) => {
  expect(element).toBeTruthy();
  return act(async () => element!.click());
};
const byLabel = (label: string, within: ParentNode = document) => within.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const toggle = (label: string) => byLabel(label, document.querySelector("[data-region=topbar]")!);
const row = (title: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-region=sidebar] [role=button]")).filter((element) => element.textContent?.includes(title)).at(-1);
const reportCard = () => document.getElementById("panel-report");
const reportSession = () => reportCard()?.querySelector("[data-report-session]")?.getAttribute("data-report-session");
const filesCard = () => document.getElementById("panel-files");

it("offers a project session's Report panel only while that session has pages, listing them when it is selected", async () => {
  const { request, push } = mountApp();
  await pressElement(row("First work"));
  expect(request).toHaveBeenCalledWith({ type: "list_pages", session: "s-one" });
  expect(toggle("Hide report panel")).toBeNull();
  expect(toggle("Show report panel")).toBeNull();
  expect(reportCard()).toBeNull();
  // Files is the project's, there with the session selected.
  expect(filesCard()).not.toBeNull();

  // A page arrives: the panel opens beside Files, like a console session's does by default.
  await push("s-one", "page-1");
  expect(toggle("Hide report panel")).not.toBeNull();
  expect(reportSession()).toBe("s-one");
  expect(filesCard()).not.toBeNull();
});

it("shows the selected session's own pages, and no Report panel for one with none", async () => {
  const { push } = mountApp();
  await push("s-one", "page-1");
  await push("s-two", "page-2");
  await pressElement(row("First work"));
  expect(reportSession()).toBe("s-one");
  await pressElement(row("Second work"));
  expect(reportSession()).toBe("s-two");
  await pressElement(row("No pages"));
  expect(reportCard()).toBeNull();
  expect(toggle("Hide report panel")).toBeNull();
  expect(toggle("Show report panel")).toBeNull();
  // The project's panels are still there.
  expect(filesCard()).not.toBeNull();
});

it("keeps Files and Terminal shared across a project's sessions and the Report panel's open state per session", async () => {
  const { push } = mountApp();
  await push("s-one", "page-1");
  await push("s-two", "page-2");
  await pressElement(row("First work"));
  expect(reportSession()).toBe("s-one");

  // Closing the Report panel of one session leaves the other's, and does not touch Files.
  await pressElement(toggle("Hide report panel"));
  expect(reportCard()).toBeNull();
  expect(toggle("Show report panel")).not.toBeNull();
  expect(filesCard()).not.toBeNull();
  await pressElement(row("Second work"));
  expect(reportSession()).toBe("s-two");

  // Opening Terminal and closing Files here is the project's: the first session sees both.
  await pressElement(toggle("Show terminal panel"));
  await pressElement(toggle("Hide files panel"));
  await pressElement(row("First work"));
  expect(filesCard()).toBeNull();
  expect(document.getElementById("panel-terminal")).not.toBeNull();
  expect(reportCard()).toBeNull();
  await pressElement(toggle("Show report panel"));
  expect(reportSession()).toBe("s-one");
});

it("counts only unseen pages, keeping focus, and leaves the pages not yet shown counted once Report opens", async () => {
  const { push, receive } = mountApp();
  await pressElement(row("First work"));
  await push("s-one", "first");
  // The panel is on screen showing it, so it is seen at once.
  expect(toggle("Hide report panel")).not.toBeNull();
  // The pane is hidden from here on: an arrival opens the panel again (as it does for the session's closed one), and the toggle keeps counting what is not shown.
  act(() => visibility.aside.set(false));
  onTestFinished(() => act(() => visibility.aside.set(true)));
  const button = toggle("Show report panel")!;
  act(() => button.focus());
  expect(document.activeElement).toBe(button);

  await receive({ type: "page_list", id: null, session_id: "s-one", pages: [pageOf("older", "s-one", markdownContent("Old"), 1)] });
  await receive({ type: "page_submission", session_id: "s-one", page: "older", submission: { note: "x" }, submission_revision: 1 });
  expect(toggle("Show report panel")).toBe(button);
  const edit = (id: string, revision: number) => receive({
    type: "page_updated", page: { ...pageOf(id, "s-one", markdownContent(`Edit ${revision}`), 0), content_revision: revision },
  });
  await edit("first", 1);
  await edit("first", 2);
  expect(toggle("Show report panel (1 unseen page)")).toBe(button);
  await push("s-one", "second");
  await edit("second", 1);
  expect(toggle("Show report panel (2 unseen pages)")).toBe(button);
  expect(document.activeElement).toBe(button);
  const badge = button.closest(partSelector.badgeAnchor)!.lastElementChild!;
  expect(badge.getAttribute("aria-hidden")).toBe("true");
  expect(badge.textContent).toBe("2");

  // Showing the pane shows the newest page, which is seen; the other is still unseen, so the count stays, on the open panel's toggle.
  act(() => visibility.aside.set(true));
  expect(reportSession()).toBe("s-one");
  const open = toggle("Hide report panel (1 unseen page)")!;
  expect(open).toBe(button);
  expect(open.closest(partSelector.badgeAnchor)!.lastElementChild!.textContent).toBe("1");

  // The page shown is revised, and another pushed while following the newest: both seen at once.
  await edit("second", 2);
  await push("s-one", "third");
  expect(toggle("Hide report panel (1 unseen page)")).toBe(button);
});

it("shows how many of the reports an agent wrote at once are unseen, taking one off for each page the user reads", async () => {
  const { push } = mountApp();
  await pressElement(row("First work"));
  await push("s-one", "r1");
  await pressElement(toggle("Hide report panel"));
  // The pages arrive while another session is selected, so they do not open the panel (see `usePaneLayout.report.test.tsx`).
  await pressElement(row("Second work"));
  for (const id of ["r2", "r3", "r4", "r5", "r6"]) await push("s-one", id);
  await pressElement(row("First work"));
  expect(toggle("Show report panel (5 unseen pages)")).not.toBeNull();

  // Opening shows the newest of them only.
  await pressElement(toggle("Show report panel (5 unseen pages)"));
  expect(toggle("Hide report panel (4 unseen pages)")).not.toBeNull();
  expect(reportCard()!.textContent).toContain("6 / 6");

  const previous = () => pressElement(byLabel("Previous page", reportCard()!));
  await previous();
  expect(toggle("Hide report panel (3 unseen pages)")).not.toBeNull();
  await previous();
  await previous();
  expect(toggle("Hide report panel (1 unseen page)")).not.toBeNull();
  await previous();
  expect(toggle("Hide report panel")).not.toBeNull();
  expect(toggle("Hide report panel")!.closest(partSelector.badgeAnchor)!.textContent).toBe("");

  // Closing and reopening it later shows nothing more to read.
  await pressElement(toggle("Hide report panel"));
  expect(toggle("Show report panel")).not.toBeNull();
});

it("keeps the pages counted while the Report pane is hidden, and counts down those it shows once it is back", async () => {
  const { push } = mountApp();
  await pressElement(row("First work"));
  await push("s-one", "page-1");
  expect(toggle("Hide report panel")).not.toBeNull();
  await pressElement(toggle("Hide files panel"));
  act(() => visibility.aside.set(false));
  onTestFinished(() => act(() => visibility.aside.set(true)));
  await push("s-one", "page-2");
  await push("s-one", "page-3");
  expect(toggle("Show report panel (2 unseen pages)")).not.toBeNull();

  act(() => visibility.aside.set(true));
  expect(toggle("Hide report panel (1 unseen page)")).not.toBeNull();
});

it("keeps unseen pages per session and drops the pages deleted while Report is closed", async () => {
  const { push, receive } = mountApp();
  for (const [session, title] of [["s-one", "First work"], ["s-two", "Second work"]] as const) {
    await push(session, session);
    await pressElement(row(title));
    await pressElement(toggle("Hide report panel"));
  }
  // Nothing selected watches them, so they open nothing.
  await pressElement(row("No pages"));
  await push("s-one", "a");
  await push("s-one", "b");
  await push("s-two", "c");
  await pressElement(row("Second work"));
  expect(toggle("Show report panel (1 unseen page)")).not.toBeNull();
  // Opening one session's panel shows its only unseen page, and leaves the other session's count alone.
  await pressElement(toggle("Show report panel (1 unseen page)"));
  expect(toggle("Hide report panel")).not.toBeNull();
  await pressElement(row("First work"));
  expect(toggle("Show report panel (2 unseen pages)")).not.toBeNull();
  await receive({ type: "pages_deleted", session_id: "s-one", pages: ["a"] });
  expect(toggle("Show report panel (1 unseen page)")).not.toBeNull();
  await receive({ type: "pages_deleted", session_id: "s-one", pages: ["b"] });
  expect(toggle("Show report panel")).not.toBeNull();
});

it("caps the visible Report badge while keeping the full count in the button name", async () => {
  const { push } = mountApp(true);
  for (let i = 0; i < 100; i++) await push("s-one", `page-${i}`);
  await pressElement(row("First work"));
  const button = toggle("Show report panel (100 unseen pages)")!;
  expect(button.closest(partSelector.badgeAnchor)!.textContent).toBe("99+");
});

it("follows a deletion live: the pager's pages go, and the panel and its toggle go with the last one", async () => {
  const { push, receive } = mountApp();
  await push("s-one", "page-1");
  await push("s-one", "page-2");
  await pressElement(row("First work"));
  expect(reportSession()).toBe("s-one");
  // The newest page is shown; the other is not yet seen.
  expect(toggle("Hide report panel (1 unseen page)")).not.toBeNull();

  await receive({ type: "pages_deleted", session_id: "s-one", pages: ["page-1"] });
  expect(reportSession()).toBe("s-one");
  expect(toggle("Hide report panel")).not.toBeNull();

  await receive({ type: "pages_deleted", session_id: "s-one", pages: ["page-2"] });
  expect(reportCard()).toBeNull();
  expect(toggle("Hide report panel")).toBeNull();
  expect(toggle("Show report panel")).toBeNull();
  expect(filesCard()).not.toBeNull();

  // A page pushed afterwards brings it back, still open as it was.
  await push("s-one", "page-3");
  expect(reportSession()).toBe("s-one");
});

it("rechecks unseen pages of a closed console Report after a snapshot without counting history", async () => {
  const { push, receive, resnapshot, request } = mountApp();
  const session = sessionOf("s-console", "c-rep", undefined, "Plan release", "idle");
  await receive({ type: "session_upserted", session });
  await pressElement(row(session.title));
  expect(reportSession()).toBe(session.id);
  await pressElement(toggle("Hide report panel"));
  // Pushed while the console session is not selected, so they do not open its Report panel.
  await pressElement(row("First work"));
  await push(session.id, "kept");
  await push(session.id, "withdrawn");
  await pressElement(row(session.title));
  expect(toggle("Show report panel (2 unseen pages)")).not.toBeNull();

  request.mockClear();
  await resnapshot();
  expect(request).toHaveBeenCalledWith({ type: "list_pages", session: session.id });
  expect(toggle("Show report panel (2 unseen pages)")).not.toBeNull();
  await receive({
    type: "page_list", id: "r", session_id: session.id,
    pages: [pageOf("history", session.id, markdownContent("Old"), 1), pageOf("kept", session.id, markdownContent("New"), 0)],
  });
  expect(reportCard()).toBeNull();
  expect(toggle("Show report panel (1 unseen page)")).not.toBeNull();
  await receive({ type: "pages_deleted", session_id: session.id, pages: ["kept"] });
  expect(toggle("Show report panel")).not.toBeNull();
});

it("keeps a project session's Report panel and its toggle through a snapshot, until the re-list answers", async () => {
  const { push, resnapshot, request } = mountApp();
  await push("s-one", "page-1");
  await pressElement(row("First work"));
  const card = reportCard();
  expect(card).not.toBeNull();

  // The snapshot empties the store's pages, and the re-list is not answered here.
  request.mockClear();
  await resnapshot();
  expect(reportCard()).toBe(card);
  expect(toggle("Hide report panel")).not.toBeNull();
  expect(filesCard()).not.toBeNull();
  // One listing for the new snapshot, not one from the window and one from the panel.
  expect(request.mock.calls.filter(([message]) => (message as { type: string }).type === "list_pages")).toHaveLength(1);
});

it("keeps a session known to have no pages out of the pane through a snapshot", async () => {
  const { resnapshot } = mountApp();
  await pressElement(row("No pages"));
  await resnapshot();
  expect(reportCard()).toBeNull();
  expect(toggle("Hide report panel")).toBeNull();
  expect(toggle("Show report panel")).toBeNull();
});

it("offers the Report panel when listing a project session's pages fails, so its own failure card can say why", async () => {
  const { request } = mountApp();
  request.mockImplementation(async (body: ClientRequestBody) => {
    if (body.type === "list_pages") throw new Error("offline");
    return defaultDaemonReply(body);
  });
  await pressElement(row("First work"));
  expect(toggle("Hide report panel")).not.toBeNull();
  expect(reportSession()).toBe("s-one");
});

it("clears a failed listing once the store holds a list, so a later snapshot does not bring back an emptied panel", async () => {
  const { request, receive, resnapshot } = mountApp();
  request.mockImplementation(async (body: ClientRequestBody) => {
    if (body.type === "list_pages") throw new Error("offline");
    return defaultDaemonReply(body);
  });
  await pressElement(row("First work"));
  expect(toggle("Hide report panel")).not.toBeNull();

  // Try again answers, and then every page is deleted; the daemon answers listings from here on.
  request.mockImplementation(async (body: ClientRequestBody) => defaultDaemonReply(body));
  await receive({ type: "page_list", id: null, session_id: "s-one", pages: [pageOf("page-1", "s-one", markdownContent("1"), 0)] });
  await receive({ type: "pages_deleted", session_id: "s-one", pages: ["page-1"] });
  expect(reportCard()).toBeNull();

  await resnapshot();
  expect(reportCard()).toBeNull();
  expect(toggle("Hide report panel")).toBeNull();
  expect(toggle("Show report panel")).toBeNull();
});

it("takes back an open Report card revealed by hover when the last page is deleted, handing focus on", async () => {
  fakeTimers();
  document.documentElement.style.setProperty("--peek-gap", "8px");
  onTestFinished(() => {
    document.documentElement.style.removeProperty("--peek-gap");
  });
  const { push, receive } = mountApp();
  await push("s-one", "page-1");
  await pressElement(row("First work"));
  await pressElement(toggle("Hide files panel"));
  act(() => visibility.aside.set(false));
  expect(reportCard()!.closest("[data-pane=aside]")!.hasAttribute("inert")).toBe(true);

  const button = toggle("Show report panel")!;
  const pointer = (type: string) => new PointerEvent(type, { pointerType: "mouse", bubbles: type !== "pointerenter" });
  await act(async () => {
    button.dispatchEvent(pointer("pointerover"));
    button.dispatchEvent(pointer("pointerenter"));
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(PANE_INSET_MS); });
  expect(reportCard()).not.toBeNull();
  expect(reportCard()!.closest("[data-pane=aside]")!.hasAttribute("inert")).toBe(false);
  act(() => reportCard()!.querySelector<HTMLElement>("[data-in-report]")!.focus());
  // The last input was a hardware key, so the ring follows the handoff; a press would leave it off.
  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })); });
  act(() => setInteractionModality("pointer"));

  await receive({ type: "pages_deleted", session_id: "s-one", pages: ["page-1"] });
  expect(reportCard()).toBeNull();
  // The card's focus was handed on, with the ring (the mocked terminal cannot take it itself).
  expect(getInteractionModality()).toBe("keyboard");
});

it("takes back a floating Report panel at once when its last page is deleted, handing its focus on", async () => {
  const { push, receive } = mountApp(true);
  await push("s-one", "page-1");
  await pressElement(row("First work"));
  await pressElement(toggle("Show report panel (1 unseen page)"));
  expect(reportCard()).not.toBeNull();
  act(() => reportCard()!.querySelector<HTMLElement>("[data-in-report]")!.focus());
  // The last input was a hardware key, so the ring follows the handoff; a press would leave it off.
  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })); });
  act(() => setInteractionModality("pointer"));

  await receive({ type: "pages_deleted", session_id: "s-one", pages: ["page-1"] });
  // Not left fading away as a blank card.
  expect(reportCard()).toBeNull();
  expect(getInteractionModality()).toBe("keyboard");
});
